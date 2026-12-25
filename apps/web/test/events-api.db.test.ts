import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { accessGrants } from '../server/db/schema'
import { eventId, publish, resetRing, startBus, stopBus, type LiveEvent } from '../server/utils/bus'
import { anonymous, signInAs } from './helpers/app'
import { TEST_DATABASE_URL, useTestDb } from './helpers/db'
import { seedBasics, seedTeam } from './helpers/seed'

const db = useTestDb()
beforeAll(() => startBus(TEST_DATABASE_URL))
afterAll(() => stopBus())
const opened: ReadableStreamDefaultReader<Uint8Array>[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const r of opened.splice(0)) await r.cancel().catch(() => {})
})

/** Reads an event stream into parsed messages. */
function reading(res: Response) {
  const reader = res.body!.getReader()
  opened.push(reader)
  const decoder = new TextDecoder()
  const state = { raw: '', closed: false }
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (done) { state.closed = true; return }
      state.raw += decoder.decode(value, { stream: true })
    }
  })()
  const messages = () => state.raw.split('\n\n').filter((b) => b.includes('data:')).map((b) => ({
    id: Number(/^id: [0-9a-f]+-(\d+)$/m.exec(b)?.[1] ?? NaN),
    event: /^event: (.+)$/m.exec(b)?.[1] ?? 'message',
    data: JSON.parse(/^data: (.+)$/m.exec(b)![1]!) as Record<string, unknown>,
  }))
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 150 && !ok(); i++) await new Promise((r) => setTimeout(r, 10))
  }
  return { state, messages, until }
}
const itemEvent = (teamId: string, groupId: string): LiveEvent => ({ type: 'item.changed', teamId, checklistId: 'c1', groupId, version: 3 })

test('the event stream needs a session', async () => {
  expect((await anonymous.get('/api/events')).status).toBe(401)
})

test('a signed-in person gets an event stream with only the fields of the event type', async () => {
  const s = await seedBasics(db())
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const res = await viewer.open('/api/events')
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toContain('text/event-stream')
  const r = reading(res)
  await r.until(() => r.state.raw.includes(': connected'))
  await publish(db(), itemEvent(s.teamId, 'V-222400'))
  await r.until(() => r.messages().length === 1)
  expect(r.messages()[0]).toMatchObject({ event: 'message', data: { type: 'item.changed', checklistId: 'c1', groupId: 'V-222400', version: 3 } })
  expect(Object.keys(r.messages()[0]!.data).sort()).toEqual(['checklistId', 'groupId', 'type', 'version'])
  expect(r.messages()[0]!.id).toBeGreaterThan(0)
})

test('a person receives no event for a team they are not in, and installation-wide events reach everyone', async () => {
  const s = await seedBasics(db())
  const other = await seedTeam(db(), 'Other')
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const r = reading(await viewer.open('/api/events'))
  await r.until(() => r.state.raw.includes(': connected'))
  await publish(db(), itemEvent(other, 'V-secret'))
  await publish(db(), { type: 'catalog.changed', teamId: null, slug: 'asd' })
  await r.until(() => r.messages().length === 1)
  expect(r.messages().map((m) => m.data.type)).toEqual(['catalog.changed'])
  expect(r.state.raw).not.toContain('V-secret')
})

test('a person whose access is removed has their stream closed', async () => {
  const s = await seedBasics(db())
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const r = reading(await viewer.open('/api/events'))
  await r.until(() => r.state.raw.includes(': connected'))
  await db().delete(accessGrants).where(eq(accessGrants.userId, viewer.userId))
  await publish(db(), { type: 'settings.changed', teamId: null, area: 'roles' })
  await r.until(() => r.state.closed)
  expect(r.state.closed).toBe(true)
})

test('reconnecting with Last-Event-ID replays what was missed, for the caller\'s teams only', async () => {
  const s = await seedBasics(db())
  const other = await seedTeam(db(), 'Other')
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const first = reading(await viewer.open('/api/events'))
  await first.until(() => first.state.raw.includes(': connected'))
  await publish(db(), itemEvent(s.teamId, 'V-1'))
  await first.until(() => first.messages().length === 1)
  const seen = first.messages()[0]!.id
  await publish(db(), itemEvent(s.teamId, 'V-2'))
  await publish(db(), itemEvent(other, 'V-other'))
  await publish(db(), itemEvent(s.teamId, 'V-3'))
  await first.until(() => first.messages().length === 3)
  const again = reading(await viewer.open('/api/events', { 'last-event-id': eventId(seen) }))
  await again.until(() => again.messages().length === 2)
  expect(again.messages().map((m) => m.data.groupId)).toEqual(['V-2', 'V-3'])
})

test('an id older than the ring, or from before a restart, gets a resync event', async () => {
  const s = await seedBasics(db())
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  resetRing(1000)
  const ahead = reading(await viewer.open('/api/events', { 'last-event-id': eventId(5) }))
  await ahead.until(() => ahead.messages().length === 1)
  expect(ahead.messages()[0]).toMatchObject({ event: 'resync' })
  const lost = reading(await viewer.open(`/api/events?lastEventId=${eventId(999999)}`))
  await lost.until(() => lost.messages().length === 1)
  expect(lost.messages()[0]!.event).toBe('resync')
})

test('the stream sends a heartbeat comment within 25 seconds', async () => {
  const s = await seedBasics(db())
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const r = reading(await viewer.open('/api/events'))
  await r.until(() => r.state.raw.includes(': connected'))
  expect(r.state.raw).not.toContain(': ping')
  vi.advanceTimersByTime(25_000)
  await r.until(() => r.state.raw.includes(': ping'))
  expect(r.state.raw).toContain(': ping')
})

test('a page starts from where the stream stood when it was drawn, so a change made in between is not missed', async () => {
  const s = await seedBasics(db())
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const { live } = await viewer.get<{ live: string }>('/api/bootstrap').then((r) => r.body)
  await publish(db(), itemEvent(s.teamId, 'V-between'))
  await new Promise((r) => setTimeout(r, 50))
  const r = reading(await viewer.open(`/api/events?lastEventId=${live}`))
  await r.until(() => r.messages().length === 1)
  expect(r.messages().map((m) => m.data.groupId)).toEqual(['V-between'])
})

test('a position from another process, such as another replica or the one before a restart, makes the page reload', async () => {
  const s = await seedBasics(db())
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const r = reading(await viewer.open('/api/events', { 'last-event-id': `${'0'.repeat(12)}-1` }))
  await r.until(() => r.messages().length === 1)
  expect(r.messages()[0]!.event).toBe('resync')
})

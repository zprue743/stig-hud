import net from 'node:net'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { publish, startBus, stopBus, subscribe, type LiveEvent } from '../server/utils/bus'
import { TEST_DATABASE_URL, useTestDb } from './helpers/db'

const db = useTestDb()
beforeAll(() => startBus(TEST_DATABASE_URL))
afterAll(() => stopBus())

function collect() {
  const got: { e: LiveEvent; id: number }[] = []
  const stop = subscribe((e, id) => got.push({ e, id }))
  const wait = async (n: number) => {
    for (let i = 0; i < 100 && got.length < n; i++) await new Promise((r) => setTimeout(r, 10))
    return got
  }
  return { got, stop, wait }
}
const item = (groupId: string): LiveEvent => ({ type: 'item.changed', teamId: 't1', checklistId: 'c1', groupId, version: 2 })

test('an event published on one connection reaches a subscriber on another, with rising ids', async () => {
  const c = collect()
  await publish(db(), item('V-1'))
  await publish(db(), item('V-2'))
  const got = await c.wait(2)
  c.stop()
  expect(got.map((g) => g.e)).toEqual([item('V-1'), item('V-2')])
  expect(got[1]!.id).toBe(got[0]!.id + 1)
})

test('an event published in a transaction that rolls back is never delivered', async () => {
  const c = collect()
  await expect(db().transaction(async (tx) => {
    await publish(tx, item('V-rolled-back'))
    throw new Error('undo')
  })).rejects.toThrow('undo')
  await db().transaction(async (tx) => { await publish(tx, item('V-committed')) })
  const got = await c.wait(1)
  await new Promise((r) => setTimeout(r, 50))
  c.stop()
  expect(got.map((g) => (g.e as { groupId: string }).groupId)).toEqual(['V-committed'])
})

test('a subscriber that has stopped receives nothing more', async () => {
  const c = collect()
  c.stop()
  const other = collect()
  await publish(db(), item('V-3'))
  await other.wait(1)
  other.stop()
  expect(c.got).toHaveLength(0)
})

test('after the database has been away for a while the connection comes back, and everyone is told to reload', async () => {
  await stopBus()
  // Stands between the bus and Postgres, so the test can take the database away and bring it back.
  const target = new URL(TEST_DATABASE_URL)
  const open = new Set<net.Socket>()
  const proxy = () => net.createServer((from) => {
    const to = net.connect(Number(target.port || 5432), target.hostname)
    for (const x of [from, to]) { open.add(x); x.on('error', () => {}); x.on('close', () => open.delete(x)) }
    from.pipe(to).pipe(from)
  })
  const listen = async (s: net.Server, port: number) => { await new Promise<void>((r) => s.listen(port, '127.0.0.1', r)); return (s.address() as net.AddressInfo).port }
  const first = proxy()
  const port = await listen(first, 0)
  const through = new URL(TEST_DATABASE_URL)
  through.host = `127.0.0.1:${port}`
  await startBus(through.toString())
  const seen: string[] = []
  subscribe((e) => seen.push(e.type))
  for (const s of open) s.destroy()
  await new Promise((r) => first.close(r))
  await new Promise((r) => setTimeout(r, 1500)) // Long enough for the first try to fail.
  const second = proxy()
  await listen(second, port)
  await vi.waitFor(() => expect(seen).toContain('resync'), { timeout: 6000, interval: 50 })
  await publish(db(), item('V-after'))
  await vi.waitFor(() => expect(seen).toContain('item.changed'), { timeout: 2000 })
  await stopBus()
  for (const s of open) s.destroy()
  second.close()
}, 15_000)

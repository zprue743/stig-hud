import { exportCklb, parseXccdf } from '@astra/core'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startBus, stopBus, subscribe, type LiveEvent } from '../server/utils/bus'
import { signInAs } from './helpers/app'
import { TEST_DATABASE_URL, useTestDb } from './helpers/db'
import { miniXccdf, nextReleaseXccdf, seedBasics, seedNextRelease } from './helpers/seed'

const db = useTestDb()
beforeAll(() => startBus(TEST_DATABASE_URL))
afterAll(() => stopBus())

/** Runs an action and returns the live events it caused. */
async function during(action: () => Promise<unknown>): Promise<LiveEvent[]> {
  // Let events from earlier steps arrive first, so only this action's are collected.
  await new Promise((r) => setTimeout(r, 80))
  const got: LiveEvent[] = []
  const stop = subscribe((e) => { if (e.type !== 'resync') got.push(e) })
  await action()
  await new Promise((r) => setTimeout(r, 80))
  stop()
  return got
}
async function setup() {
  const s = await seedBasics(db())
  const lead = await signInAs(db(), { teams: { [s.teamId]: 'lead' } })
  const admin = await signInAs(db(), { admin: true })
  return { ...s, lead, admin }
}

test('checklist writes announce themselves to the owning team', async () => {
  const s = await setup()
  let checklistId = ''
  expect(await during(async () => {
    checklistId = (await s.lead.send('POST', '/api/checklists', { repositoryId: s.repositoryId, versionId: s.versionId })).body.id
  })).toEqual([{ type: 'checklist.changed', teamId: s.teamId, checklistId, repositoryId: s.repositoryId }])

  const items = (await s.lead.get(`/api/checklists/${checklistId}/items`)).body as { id: string; groupId: string; version: number }[]
  const first = items[0]!
  expect(await during(() => s.lead.send('PUT', `/api/items/${first.id}/decision`, { status: 'open', findingDetails: 'Broken.', comments: '' })))
    .toEqual([{ type: 'item.changed', teamId: s.teamId, checklistId, groupId: first.groupId, version: first.version + 1 }])
  expect(await during(() => s.lead.send('PUT', `/api/items/${first.id}/decision`, { status: 'open', findingDetails: '', comments: '' }))).toEqual([])
  expect(await during(() => s.lead.send('POST', `/api/items/${first.id}/evidence`, { kind: 'note', note: 'Seen.' })))
    .toEqual([{ type: 'item.changed', teamId: s.teamId, checklistId, groupId: first.groupId, version: first.version + 1 }])

  const bench = parseXccdf(miniXccdf)
  const file = new File([exportCklb({
    benchmarkTitle: bench.title, version: bench.version, release: bench.release, target: { hostName: '', fqdn: '', role: 'None', comments: '' }, rules: bench.rules,
    items: [{ groupId: items[1]!.groupId, status: 'not_applicable', findingDetails: '', comments: 'None here.', severityOverride: null, overrideJustification: '', needsRereview: false }],
  })], 'in.cklb')
  const form = new FormData()
  form.append('file', file)
  form.append('groupIds', JSON.stringify([items[1]!.groupId]))
  expect(await during(() => s.lead.upload(`/api/checklists/${checklistId}/import`, form)))
    .toEqual([{ type: 'checklist.changed', teamId: s.teamId, checklistId, repositoryId: s.repositoryId }])

  const newer = await seedNextRelease(db())
  const upgraded = await during(() => s.lead.send('POST', `/api/checklists/${checklistId}/upgrade`, { toVersionId: newer }))
  expect(upgraded).toHaveLength(1)
  expect(upgraded[0]).toMatchObject({ type: 'checklist.changed', teamId: s.teamId, repositoryId: s.repositoryId })
  expect((upgraded[0] as { checklistId: string }).checklistId).not.toBe(checklistId)
})

test('a stale decision answers 409 with the current item and announces nothing', async () => {
  const s = await setup()
  const checklistId = (await s.lead.send('POST', '/api/checklists', { repositoryId: s.repositoryId, versionId: s.versionId })).body.id
  const first = ((await s.lead.get(`/api/checklists/${checklistId}/items`)).body as { id: string; version: number }[])[0]!
  await s.lead.send('PUT', `/api/items/${first.id}/decision`, { status: 'open', findingDetails: 'First.', comments: '', expectedVersion: first.version })
  let reply: { status: number; body: { data: { item: { findingDetails: string; version: number } } } } | undefined
  const events = await during(async () => {
    reply = await s.lead.send('PUT', `/api/items/${first.id}/decision`, { status: 'not_applicable', findingDetails: '', comments: 'Second.', expectedVersion: first.version })
  })
  expect(reply!.status).toBe(409)
  expect(reply!.body.data.item).toMatchObject({ findingDetails: 'First.', status: 'open', version: first.version + 1 })
  expect(events).toEqual([])
})

test('library, settings, access and repository changes are announced', async () => {
  const s = await setup()
  const form = new FormData()
  form.append('file', new File([nextReleaseXccdf()], 'next.xml'))
  expect(await during(() => s.admin.upload('/api/library/upload', form))).toEqual([{ type: 'catalog.changed', teamId: null, slug: 'asd' }])
  expect(await during(() => s.admin.send('PUT', '/api/settings', { marking: { preset: 'cui' } }))).toContainEqual({ type: 'settings.changed', teamId: null, area: 'banner' })
  expect(await during(() => s.admin.send('PUT', '/api/settings', { reviewIntervalDays: 60 }))).toContainEqual({ type: 'settings.changed', teamId: null, area: 'review' })
  expect(await during(() => s.lead.send('POST', `/api/teams/${s.teamId}/members`, { login: 'newcomer', role: 'viewer' }))).toEqual([{ type: 'settings.changed', teamId: null, area: 'roles' }])
  const added = await during(() => s.lead.send('POST', '/api/repositories', { teamId: s.teamId, fullPath: 'acme/new' }))
  expect(added).toHaveLength(1)
  expect(added[0]).toMatchObject({ type: 'repository.changed', teamId: s.teamId })
})

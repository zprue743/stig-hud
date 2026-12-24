import path from 'node:path'
import { loadPack } from '@astra/ai'
import { MockLanguageModelV4 } from 'ai/test'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, expect, test } from 'vitest'
import type { ChangeRequestInput } from '../server/codehost/types'
import { codeHosts, fixes, repositories } from '../server/db/schema'
import { createChecklist, decideItem, listItems } from '../server/repos/checklists'
import { openFixRequest, setFixDeps } from '../server/repos/fixes'
import { syncRecord } from '../server/repos/record'
import { setTriggerDeps } from '../server/repos/triggers'
import { ConflictError } from '../server/utils/errors'
import { signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedBasics, seedTeam } from './helpers/seed'

const db = useTestDb()
const HEAD = 'b'.repeat(40)
const COOKIE = 'V-222576'
let pack: Awaited<ReturnType<typeof loadPack>>
beforeAll(async () => { pack = await loadPack(path.join(import.meta.dirname, '../../../packs/asd')) })

let opened: ChangeRequestInput | undefined
let inRepo: Record<string, string> = {}
let hooks: { url: string; secret: string }[] = []
let hookAnswer: 'created' | 'exists' | 'manual' = 'created'
const host = async () => ({
  kind: 'gitlab',
  resolveRef: async () => HEAD,
  readFile: async (_r: unknown, _sha: string, p: string) => inRepo[p] ?? null,
  openChangeRequest: async (_r: unknown, input: ChangeRequestInput) => { opened = input; return { number: 9, url: 'https://gitlab.example/acme/app/-/merge_requests/9', state: 'open', draft: input.draft } },
  ensureWebhook: async (_r: unknown, url: string, secret: string) => { hooks.push({ url, secret }); return hookAnswer },
}) as never
afterEach(() => { setFixDeps({}); setTriggerDeps({}); opened = undefined; inRepo = {}; hooks = []; hookAnswer = 'created' })

async function setup() {
  const s = await seedBasics(db())
  const [h] = await db().insert(codeHosts).values({ kind: 'gitlab', name: 'GitLab', baseUrl: 'https://gitlab.example', authKind: 'token' }).returning()
  await db().update(repositories).set({ codeHostId: h!.id, externalId: '31', defaultBranch: 'main' }).where(eq(repositories.id, s.repositoryId))
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  const item = (await listItems(db(), checklistId, {})).find((i) => i.groupId === COOKIE)!
  await decideItem(db(), item.id, { userId: s.userId, role: 'reviewer' }, { status: 'open', findingDetails: 'httpOnly is false.', comments: '' })
  setFixDeps({ host, pack: async () => pack, model: async () => ({ model: new MockLanguageModelV4({}), label: 'L' }) })
  setTriggerDeps({ host })
  return { ...s, checklistId, hostId: h!.id }
}

test('syncing the record opens a request with the three files, cut from the head of the default branch', async () => {
  const s = await setup()
  const r = await syncRecord(db(), s.repositoryId)
  expect(r).toEqual({ number: 9, url: 'https://gitlab.example/acme/app/-/merge_requests/9', requestName: 'merge request', files: 3 })
  expect(opened).toMatchObject({ base: 'main', baseSha: HEAD, branch: `stig/record-${HEAD.slice(0, 7)}`, title: 'Update the STIG record', draft: false, labels: ['stig'] })
  expect(opened!.files.map((f) => [f.path, f.existed])).toEqual([['.stig/asd.cklb', false], ['.stig/system-profile.md', false], ['.stig/README.md', false]])
  expect(opened!.files[0]!.content).toContain('httpOnly is false.')
  expect(opened!.body).toMatch(/1 Open/)
})

test('only the files that differ from the repository are in the request, and none means there is nothing to open', async () => {
  const s = await setup()
  await syncRecord(db(), s.repositoryId)
  const all = opened!.files
  inRepo = { [all[0]!.path]: 'an older checklist\n', [all[1]!.path]: all[1]!.content!, [all[2]!.path]: all[2]!.content! }
  await syncRecord(db(), s.repositoryId)
  expect(opened!.files.map((f) => [f.path, f.existed])).toEqual([['.stig/asd.cklb', true]])
  inRepo = Object.fromEntries(all.map((f) => [f.path, f.content!]))
  opened = undefined
  await expect(syncRecord(db(), s.repositoryId)).rejects.toThrow(ConflictError)
  await expect(syncRecord(db(), s.repositoryId)).rejects.toThrow(/already up to date/)
  expect(opened).toBeUndefined()
})

test('a fix request carries the record when the repository keeps one, and not otherwise', async () => {
  const s = await setup()
  const draft = () => db().insert(fixes).values({ repositoryId: s.repositoryId, groupIds: [COOKIE], title: 'Set the cookie HttpOnly', summary: 's', baseSha: HEAD, state: 'verified', changes: [{ path: 'src/server.ts', before: 'a\n', after: 'b\n' }], verify: { fixed: [COOKIE], worse: [], unconfirmed: [] } }).returning()
  const [plain] = await draft()
  await openFixRequest(db(), plain!.id, {})
  expect(opened!.files.map((f) => f.path)).toEqual(['src/server.ts'])
  expect(opened!.body).not.toContain('.stig/')

  await db().update(repositories).set({ recordInRepo: true })
  const [withRecord] = await draft()
  await openFixRequest(db(), withRecord!.id, {})
  expect(opened!.files.map((f) => f.path)).toEqual(['src/server.ts', '.stig/asd.cklb', '.stig/system-profile.md', '.stig/README.md'])
  expect(opened!.body).toContain('.stig/')
})

test('a team lead changes what starts a scan; turning a trigger on asks the host for a webhook', async () => {
  const s = await setup()
  const lead = await signInAs(db(), { teams: { [s.teamId]: 'lead' } })
  const off = await lead.send('PUT', `/api/repositories/${s.repositoryId}/settings`, { scanOnPush: false, scanOnPr: false, weeklyScan: true, recordInRepo: true })
  expect(off.status).toBe(200)
  expect(off.body).toMatchObject({ scanOnPush: false, scanOnPr: false, weeklyScan: true, recordInRepo: true, webhook: 'not_needed' })
  expect(hooks).toEqual([])

  const on = await lead.send('PUT', `/api/repositories/${s.repositoryId}/settings`, { scanOnPush: true, scanOnPr: false, weeklyScan: true, recordInRepo: true })
  expect(on.body).toMatchObject({ scanOnPush: true, webhook: 'created' })
  expect(hooks).toHaveLength(1)
  expect(hooks[0]!.url).toMatch(new RegExp(`/webhooks/host/${s.hostId}$`))
  expect(hooks[0]!.secret.length).toBeGreaterThan(20)
  expect((await db().select().from(repositories).where(eq(repositories.id, s.repositoryId)))[0]).toMatchObject({ scanOnPush: true, weeklyScan: true, recordInRepo: true })
  expect((await lead.get(`/api/repositories/${s.repositoryId}/settings`)).body).toMatchObject({ scanOnPush: true, scanOnPr: false, weeklyScan: true, recordInRepo: true, connected: true, requestName: 'merge request', updates: 'scheduled_check' })

  hookAnswer = 'manual'
  expect((await lead.send('PUT', `/api/repositories/${s.repositoryId}/settings`, { scanOnPush: true, scanOnPr: true, weeklyScan: false, recordInRepo: false })).body).toMatchObject({ webhook: 'manual' })
})

test('the settings and the record are guarded by role and team', async () => {
  const s = await setup()
  const body = { scanOnPush: true, scanOnPr: false, weeklyScan: false, recordInRepo: false }
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  expect((await reviewer.send('PUT', `/api/repositories/${s.repositoryId}/settings`, body)).status).toBe(403)
  expect((await reviewer.get(`/api/repositories/${s.repositoryId}/settings`)).status).toBe(200)
  expect((await reviewer.send('POST', `/api/repositories/${s.repositoryId}/sync-record`, {})).status).toBe(200)
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  expect((await viewer.send('POST', `/api/repositories/${s.repositoryId}/sync-record`, {})).status).toBe(403)
  const outsider = await signInAs(db(), { teams: { [await seedTeam(db(), 'Other')]: 'lead' } })
  expect((await outsider.send('PUT', `/api/repositories/${s.repositoryId}/settings`, body)).status).toBe(404)
  expect((await outsider.get(`/api/repositories/${s.repositoryId}/settings`)).status).toBe(404)
  expect((await outsider.send('POST', `/api/repositories/${s.repositoryId}/sync-record`, {})).status).toBe(404)
  expect(hooks).toEqual([])
})

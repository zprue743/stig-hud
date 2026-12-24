import path from 'node:path'
import { FACTS, loadPack, type Fact, type FactValue, type ScanResult } from '@astra/ai'
import type { Assessment } from '@astra/core'
import { MockLanguageModelV4 } from 'ai/test'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { checklistItems, scanEvents, scans, settings } from '../server/db/schema'
import { recordResults, setScanDeps } from '../server/repos/scans'
import { signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedBasics, seedTeam } from './helpers/seed'

const db = useTestDb()
const COMMIT = 'a'.repeat(40)
const CAT1 = 'V-222400', COOKIE = 'V-222576', STANDARDS = 'V-222653'

let pack: Awaited<ReturnType<typeof loadPack>>
beforeAll(async () => { pack = await loadPack(path.join(import.meta.dirname, '../../../packs/asd')) })
let queued: string[] = []
afterEach(() => { setScanDeps({}); queued = [] })

const facts = () => Object.fromEntries(FACTS.map((f) => [f, 'unknown'])) as Record<Fact, FactValue>
const a = (groupId: string, over: Partial<Assessment> = {}): Assessment => ({ groupId, status: 'not_a_finding', confidence: 'high', rationale: 'Read the session setup.', findingDetails: 'The cookie is HttpOnly.', citations: [{ path: 'src/server.ts', startLine: 40, endLine: 40, quote: 'httpOnly: true,' }], ...over })
const result = (assessments: Assessment[], verify: ScanResult['verify'] = {}): ScanResult => ({ state: 'completed', profileFacts: facts(), profileNotes: '', assessments, undetermined: [], reasons: {}, verify, modelFailures: [], tokens: 10 })

async function setup() {
  const s = await seedBasics(db())
  const m = { model: new MockLanguageModelV4({}), label: 'Lab vLLM, small' }
  setScanDeps({ enqueue: async (id) => { queued.push(id) }, pack: async () => pack, models: async () => ({ profile: m, assess: m, verify: m }) })
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const outsider = await signInAs(db(), { teams: { [await seedTeam(db())]: 'lead' } })
  const checklistId: string = (await reviewer.send('POST', '/api/checklists', { repositoryId: s.repositoryId, versionId: s.versionId })).body.id
  const started = await reviewer.send('POST', '/api/scans', { repositoryId: s.repositoryId, scope: 'full', depth: 'standard' })
  expect(started.status).toBe(200)
  const scanId: string = started.body.id
  const record = (assessments: Assessment[], verify: ScanResult['verify'] = {}) => recordResults(db(), scanId, result(assessments, verify), COMMIT)
  const pending = async () => (await reviewer.get(`/api/checklists/${checklistId}/proposals`)).body as { id: string; groupId: string; status: string; evidence: unknown[]; flags: Record<string, boolean> }[]
  const itemOf = async (groupId: string) => (await db().select().from(checklistItems).where(eq(checklistItems.checklistId, checklistId))).find((i) => i.groupId === groupId)!
  return { ...s, reviewer, viewer, outsider, checklistId, scanId, record, pending, itemOf }
}

test('starting a scan queues it on the default branch and records who started it', async () => {
  const s = await setup()
  expect(queued).toEqual([s.scanId])
  const got = await s.reviewer.get(`/api/scans/${s.scanId}`)
  expect(got.body).toMatchObject({ id: s.scanId, state: 'queued', ref: 'main', scope: { kind: 'full' }, depth: 'standard', startedByName: expect.any(String), models: { assess: 'Lab vLLM, small' } })
  const list = await s.viewer.get(`/api/scans?repositoryId=${s.repositoryId}`)
  expect(list.body.map((x: { id: string }) => x.id)).toEqual([s.scanId])
})

test('a viewer cannot start or stop a scan, and another team cannot see it', async () => {
  const s = await setup()
  expect((await s.viewer.send('POST', '/api/scans', { repositoryId: s.repositoryId, scope: 'full', depth: 'standard' })).status).toBe(403)
  expect((await s.viewer.send('POST', `/api/scans/${s.scanId}/stop`)).status).toBe(403)
  expect((await s.outsider.get(`/api/scans/${s.scanId}`)).status).toBe(404)
  expect((await s.outsider.get(`/api/scans?repositoryId=${s.repositoryId}`)).status).toBe(404)
  expect((await s.outsider.send('POST', '/api/scans', { repositoryId: s.repositoryId, scope: 'full', depth: 'standard' })).status).toBe(404)
  expect((await s.outsider.get(`/api/scans/${s.scanId}/events`)).status).toBe(404)
})

test('starting a scan of a rule that needs documents or an interview is refused with the reason', async () => {
  const s = await setup()
  const r = await s.reviewer.send('POST', '/api/scans', { repositoryId: s.repositoryId, scope: [STANDARDS], depth: 'standard' })
  expect(r.status).toBe(422)
  expect(r.text).toContain(STANDARDS)
})

test('the new-scan form is told which provider will receive code and how many rules can be scanned', async () => {
  const s = await setup()
  const o = (await s.reviewer.get(`/api/scans/options?repositoryId=${s.repositoryId}`)).body
  expect(o).toMatchObject({ defaultBranch: 'main', defaultTokenBudget: 2_000_000, models: { assess: 'Lab vLLM, small' }, total: 3, scannable: 2 })
  // The fixture repository was added by hand and has no code host, which the form must say before anyone presses Start.
  expect(o).toMatchObject({ ready: false })
  expect(o.notReadyReason).toMatch(/code host/)
  expect(o.rules.find((r: { groupId: string }) => r.groupId === STANDARDS)).toMatchObject({ scannable: false })
})

test('the form says what is missing when no model is chosen', async () => {
  const s = await setup()
  setScanDeps({ pack: async () => pack })
  const o = (await s.reviewer.get(`/api/scans/options?repositoryId=${s.repositoryId}`)).body
  expect(o).toMatchObject({ ready: false, models: null })
  expect(o.notReadyReason).toMatch(/model/i)
})

test('scan events are read in order, and a reader that missed some asks for the ones after the last it saw', async () => {
  const s = await setup()
  await db().insert(scanEvents).values([1, 2, 3, 4].map((seq) => ({ scanId: s.scanId, seq, kind: seq === 1 ? 'phase' : 'tool_call', worker: seq === 1 ? '' : 'asd-session-management', payload: { n: seq } })))
  const all = (await s.viewer.get(`/api/scans/${s.scanId}/events`)).body
  expect(all.events.map((e: { seq: number }) => e.seq)).toEqual([1, 2, 3, 4])
  expect(all.last).toBe(4)
  const rest = (await s.viewer.get(`/api/scans/${s.scanId}/events?after=2`)).body
  expect(rest.events.map((e: { seq: number }) => e.seq)).toEqual([3, 4])
  expect((await s.viewer.get(`/api/scans/${s.scanId}/events?after=4`)).body).toMatchObject({ events: [], last: 4 })
})

test('a reviewer stops a queued scan', async () => {
  const s = await setup()
  expect((await s.reviewer.send('POST', `/api/scans/${s.scanId}/stop`)).status).toBe(200)
  expect((await db().select().from(scans).where(eq(scans.id, s.scanId)))[0]!.state).toBe('stopped')
  expect((await s.reviewer.send('POST', `/api/scans/${s.scanId}/stop`)).status).toBe(409)
})

test('pending proposals are listed with their evidence, and shown on the checklist and the rule', async () => {
  const s = await setup()
  await s.record([a(COOKIE, { status: 'open', confidence: 'medium' })])
  const [p] = await s.pending()
  expect(p).toMatchObject({ groupId: COOKIE, status: 'open', flags: { needsCloserLook: true }, evidence: [{ path: 'src/server.ts', startLine: 40, quote: 'httpOnly: true,' }] })
  const rows = (await s.viewer.get(`/api/checklists/${s.checklistId}/items`)).body as { groupId: string; proposal: unknown }[]
  expect(rows.find((r) => r.groupId === COOKIE)!.proposal).toMatchObject({ id: p!.id, status: 'open', confidence: 'medium' })
  expect(rows.find((r) => r.groupId === CAT1)!.proposal).toBeNull()
  const detail = (await s.viewer.get(`/api/items/${(await s.itemOf(COOKIE)).id}`)).body
  expect(detail.proposal).toMatchObject({ id: p!.id, rationale: 'Read the session setup.', evidence: [{ path: 'src/server.ts' }] })
  expect((await s.outsider.get(`/api/checklists/${s.checklistId}/proposals`)).status).toBe(404)
})

test('the checklist can be narrowed to the rules a scan left for a person: a proposal, or a CAT I rule that needs a decision', async () => {
  const s = await setup()
  await s.record([a(COOKIE, { status: 'open', confidence: 'medium' }), a(CAT1, { status: 'not_a_finding', confidence: 'medium' })])
  const rows = (await s.viewer.get(`/api/checklists/${s.checklistId}/items?proposed=1`)).body as { groupId: string; proposal: unknown; needsDecision: boolean }[]
  expect(rows.map((r) => r.groupId).sort()).toEqual([CAT1, COOKIE].sort())
  expect(rows.find((r) => r.groupId === CAT1)).toMatchObject({ proposal: null, needsDecision: true })
})

test('the checklist can be narrowed to regressions, and the rule shows what changed', async () => {
  const s = await setup()
  await s.record([a(COOKIE), a(STANDARDS, { status: 'open' })])
  const first = (await s.pending()).find((p) => p.groupId === COOKIE)!
  expect((await s.reviewer.send('POST', `/api/proposals/${first.id}/accept`, {})).status).toBe(200)
  await s.record([a(COOKIE, { status: 'open' })])
  const rows = (await s.viewer.get(`/api/checklists/${s.checklistId}/items?regression=true`)).body as { groupId: string; proposal: { regression: boolean } }[]
  expect(rows.map((r) => r.groupId)).toEqual([COOKIE])
  expect(rows[0]!.proposal.regression).toBe(true)
  const detail = (await s.viewer.get(`/api/items/${(await s.itemOf(COOKIE)).id}`)).body
  // The second result is for the same commit, so the code is known not to have changed.
  expect(detail.proposal.regression).toMatchObject({ causes: ['nothing_relevant_changed'], compared: true, commits: [], ruleText: null })
})

test('accepting a proposal sets the status and writes it to the history; a viewer and another team cannot', async () => {
  const s = await setup()
  await s.record([a(COOKIE, { status: 'open' })])
  const [p] = await s.pending()
  expect((await s.viewer.send('POST', `/api/proposals/${p!.id}/accept`, {})).status).toBe(403)
  expect((await s.outsider.send('POST', `/api/proposals/${p!.id}/accept`, {})).status).toBe(404)
  expect((await s.outsider.send('POST', `/api/proposals/${p!.id}/reject`, {})).status).toBe(404)
  const r = await s.reviewer.send('POST', `/api/proposals/${p!.id}/accept`, { findingDetails: 'The cookie is readable by scripts.' })
  expect(r.status).toBe(200)
  expect(await s.itemOf(COOKIE)).toMatchObject({ status: 'open', findingDetails: 'The cookie is readable by scripts.', reviewedCommit: COMMIT })
  expect(await s.pending()).toEqual([])
  expect((await s.reviewer.send('POST', `/api/proposals/${p!.id}/accept`, {})).status).toBe(409)
})

test('rejecting leaves the item unchanged', async () => {
  const s = await setup()
  await s.record([a(COOKIE, { status: 'open' })])
  const [p] = await s.pending()
  expect((await s.reviewer.send('POST', `/api/proposals/${p!.id}/reject`, { reason: 'Set by the gateway.' })).status).toBe(200)
  expect((await s.itemOf(COOKIE)).status).toBe('not_reviewed')
  expect(await s.pending()).toEqual([])
})

test('accepting Not a finding on a CAT I rule answers 409 until it is confirmed', async () => {
  const s = await setup()
  await s.record([a(CAT1)], { [CAT1]: { ran: true, agreed: true } })
  const [p] = await s.pending()
  const first = await s.reviewer.send('POST', `/api/proposals/${p!.id}/accept`, {})
  expect(first.status).toBe(409)
  expect(first.body.data).toMatchObject({ confirm: true, groupIds: [CAT1] })
  expect((await s.reviewer.send('POST', `/api/proposals/${p!.id}/accept`, { confirmCatI: true })).status).toBe(200)
  expect((await s.itemOf(CAT1)).status).toBe('not_a_finding')
})

test('bulk accept takes only high-confidence proposals and answers 409 with the list before marking CAT I rules Not applicable', async () => {
  const s = await setup()
  await s.record([a(CAT1, { status: 'not_applicable', citations: [] }), a(COOKIE), a(STANDARDS, { status: 'open', confidence: 'low' })])
  expect((await s.viewer.send('POST', '/api/proposals/bulk-accept', { checklistId: s.checklistId })).status).toBe(403)
  expect((await s.outsider.send('POST', '/api/proposals/bulk-accept', { checklistId: s.checklistId })).status).toBe(404)
  const first = await s.reviewer.send('POST', '/api/proposals/bulk-accept', { checklistId: s.checklistId })
  expect(first.status).toBe(409)
  expect(first.body.data).toMatchObject({ confirm: true, groupIds: [CAT1] })
  expect((await s.itemOf(COOKIE)).status).toBe('not_reviewed')
  const second = await s.reviewer.send('POST', '/api/proposals/bulk-accept', { checklistId: s.checklistId, confirm: true })
  expect(second.status).toBe(200)
  expect(second.body.accepted.sort()).toEqual([CAT1, COOKIE])
  expect(second.body.skipped).toMatchObject([{ groupId: STANDARDS, reason: 'not_high_confidence' }])
  expect((await s.pending()).map((p) => p.groupId)).toEqual([STANDARDS])
})

test('the system profile is read by the team and edited by a reviewer', async () => {
  const s = await setup()
  const url = `/api/repositories/${s.repositoryId}/profile`
  expect((await s.viewer.get(url)).body).toMatchObject({ notes: '', facts: { web_ui: { value: 'unknown', locked: false } } })
  expect((await s.viewer.send('PUT', url, { notes: 'x', facts: {} })).status).toBe(403)
  expect((await s.outsider.get(url)).status).toBe(404)
  const saved = await s.reviewer.send('PUT', url, { notes: 'A reporting API.', facts: { web_ui: { value: 'no', locked: true }, saml: { value: 'no', locked: false } } })
  expect(saved.status).toBe(200)
  expect((await s.viewer.get(url)).body).toMatchObject({ notes: 'A reporting API.', facts: { web_ui: { value: 'no', locked: true }, saml: { value: 'no', locked: false }, pii: { value: 'unknown' } } })
  expect((await s.reviewer.send('PUT', url, { notes: '', facts: { has_cats: { value: 'yes', locked: true } } })).status).toBe(400)
})

test('a reviewer cannot ask for more tokens than the installation allows for one scan; an admin can', async () => {
  const s = await setup()
  const [settingsRow] = await db().select().from(settings)
  const ceiling = settingsRow!.defaultTokenBudget
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const asked = await reviewer.send('POST', '/api/scans', { repositoryId: s.repositoryId, scope: 'full', depth: 'standard', tokenBudget: 50_000_000 })
  expect(asked.status).toBe(200)
  expect((await db().select().from(scans).where(eq(scans.id, asked.body.id)))[0]!.tokenBudget).toBe(ceiling)
  const less = await reviewer.send('POST', '/api/scans', { repositoryId: s.repositoryId, scope: 'full', depth: 'standard', tokenBudget: 20_000 })
  expect((await db().select().from(scans).where(eq(scans.id, less.body.id)))[0]!.tokenBudget).toBe(20_000)
  const admin = await signInAs(db(), { admin: true })
  const more = await admin.send('POST', '/api/scans', { repositoryId: s.repositoryId, scope: 'full', depth: 'standard', tokenBudget: ceiling + 1_000_000 })
  expect((await db().select().from(scans).where(eq(scans.id, more.body.id)))[0]!.tokenBudget).toBe(ceiling + 1_000_000)
})

test('the new-scan form is told which rules no scan or person has evaluated yet', async () => {
  const s = await setup()
  const evaluated = async () => Object.fromEntries(((await s.reviewer.get(`/api/scans/options?repositoryId=${s.repositoryId}`)).body.rules as { groupId: string; evaluated: boolean }[]).map((r) => [r.groupId, r.evaluated]))
  expect(await evaluated()).toMatchObject({ [CAT1]: false, [COOKIE]: false })

  // A rule the scan ran out of budget for was never looked at; one it looked at and could not settle was.
  await db().insert(scanEvents).values({ scanId: s.scanId, seq: 1, kind: 'finished', payload: { state: 'budget_exhausted', undetermined: [CAT1, COOKIE], reasons: { [CAT1]: 'model', [COOKIE]: 'budget' } } })
  expect(await evaluated()).toMatchObject({ [CAT1]: true, [COOKIE]: false })

  await s.record([a(COOKIE)])
  expect(await evaluated()).toMatchObject({ [CAT1]: true, [COOKIE]: true })
})

test('a status set by hand counts as evaluated', async () => {
  const s = await setup()
  await db().update(checklistItems).set({ status: 'not_applicable' }).where(eq(checklistItems.id, (await s.itemOf(COOKIE)).id))
  const rules = (await s.reviewer.get(`/api/scans/options?repositoryId=${s.repositoryId}`)).body.rules as { groupId: string; evaluated: boolean }[]
  expect(rules.find((r) => r.groupId === COOKIE)?.evaluated).toBe(true)
  expect(rules.find((r) => r.groupId === CAT1)?.evaluated).toBe(false)
})

test('the repository list says how far each repository\'s checklist has come', async () => {
  const s = await setup()
  const mine = async () => ((await s.reviewer.get('/api/repositories')).body as { id: string; checklist: unknown }[]).find((r) => r.id === s.repositoryId)!.checklist
  expect(await mine()).toEqual({ total: 3, open: 0, notReviewed: 3 })
  await db().update(checklistItems).set({ status: 'open' }).where(eq(checklistItems.id, (await s.itemOf(COOKIE)).id))
  expect(await mine()).toEqual({ total: 3, open: 1, notReviewed: 2 })
  const bare = ((await s.outsider.get('/api/repositories')).body as { checklist: unknown }[])
  expect(bare.every((r) => r.checklist === null)).toBe(true)
})

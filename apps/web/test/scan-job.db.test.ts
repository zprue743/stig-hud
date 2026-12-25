import path from 'node:path'
import { loadPack, FACTS, type Fact, type FactValue, type ScanEvent, type ScanInput, type ScanResult } from '@astra/ai'
import type { Assessment } from '@astra/core'
import { MockLanguageModelV4 } from 'ai/test'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { checklistItems, evidence, proposals, scanEvents, scans, systemProfiles, teams } from '../server/db/schema'
import { beat, runScanJob } from '../server/jobs/scan'
import { createChecklist, decideItem, listItems } from '../server/repos/checklists'
import { getProfile, saveProfile } from '../server/repos/profiles'
import { listScanEvents, recordResults, resumeInterruptedScans, setScanDeps, startScan, stopScan, type ScanDeps } from '../server/repos/scans'
import { updateSettings } from '../server/repos/settings'
import { RoleNotConfiguredError } from '../server/utils/errors'
import { useTestDb } from './helpers/db'
import { seedBasics } from './helpers/seed'

const db = useTestDb()
const COMMIT = 'a'.repeat(40)
// The fixture benchmark: V-222400 (SAML validity, high), V-222576 (session cookie), V-222653 (coding standards, not scannable).
const SAML = 'V-222400', COOKIE = 'V-222576', STANDARDS = 'V-222653'

let pack: Awaited<ReturnType<typeof loadPack>>
beforeAll(async () => {
  pack = await loadPack(path.join(import.meta.dirname, '../../../packs/asd'))
})

const facts = (over: Partial<Record<Fact, FactValue>> = {}) => ({ ...Object.fromEntries(FACTS.map((f) => [f, 'unknown'])), ...over }) as Record<Fact, FactValue>
const assessment = (groupId: string, over: Partial<Assessment> = {}): Assessment => ({
  groupId, status: 'open', confidence: 'high', rationale: 'The cookie is readable by scripts.', findingDetails: 'httpOnly is false at src/server.ts line 40.',
  citations: [{ path: 'src/server.ts', startLine: 40, endLine: 40, quote: 'httpOnly: false,' }], ...over,
})
const result = (assessments: Assessment[], over: Partial<ScanResult> = {}): ScanResult => ({
  state: 'completed', profileFacts: facts({ web_ui: 'yes', saml: 'no' }), profileNotes: 'An Express app.', assessments,
  undetermined: assessments.filter((a) => a.status === 'undetermined').map((a) => a.groupId), reasons: {}, verify: {}, modelFailures: [], tokens: 1234, ...over,
})

const model = () => new MockLanguageModelV4({})
let queued: string[] = []
let disposed = 0
let seenInput: ScanInput | undefined
function deps(over: Partial<ScanDeps> = {}): ScanDeps {
  return {
    enqueue: async (id) => { queued.push(id) },
    pack: async () => pack,
    models: async () => ({ profile: { model: model(), label: 'Lab, small' }, assess: { model: model(), label: 'Lab, small' }, verify: { model: model(), label: 'Lab, small' } }),
    snapshot: async () => ({ commit: COMMIT, workspace: { dispose: async () => { disposed++ } } as never, changedPaths: null }),
    runScan: async (input, onEvent) => {
      seenInput = input
      onEvent({ kind: 'phase', phase: 'profile' })
      onEvent({ kind: 'worker', worker: 'asd-session-management', event: { kind: 'tool_call', name: 'read_file', summary: 'read_file {"path":"src/server.ts"}' } })
      onEvent({ kind: 'phase', phase: 'assess' })
      const a = assessment(COOKIE)
      onEvent({ kind: 'assessment', assessment: a, dropped: 0 })
      onEvent({ kind: 'counters', counters: { planned: 1, assessed: 1, open: 1, notAFinding: 0, notApplicable: 0, undetermined: 0, tokens: 1234 } })
      onEvent({ kind: 'phase', phase: 'record' })
      return result([a])
    },
    ...over,
  }
}
afterEach(() => {
  setScanDeps({})
  queued = []
  disposed = 0
  seenInput = undefined
})

async function setup() {
  const s = await seedBasics(db())
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  const items = Object.fromEntries((await listItems(db(), checklistId, {})).map((i) => [i.groupId, i]))
  setScanDeps(deps())
  return { ...s, checklistId, items, reviewer: { userId: s.userId, role: 'reviewer' as const } }
}
const start = (s: { repositoryId: string; userId: string }, over: Partial<Parameters<typeof startScan>[1]> = {}) =>
  startScan(db(), { repositoryId: s.repositoryId, ref: 'main', scope: 'full', depth: 'standard', trigger: 'manual', ...over }, s.userId)
const scanRow = async (id: string) => (await db().select().from(scans).where(eq(scans.id, id)))[0]!
const item = async (id: string) => (await db().select().from(checklistItems).where(eq(checklistItems.id, id)))[0]!
const proposalsFor = (itemId: string) => db().select().from(proposals).where(eq(proposals.checklistItemId, itemId)).orderBy(proposals.createdAt, proposals.id)

test('startScan queues a scan with the default token budget and the models it will use', async () => {
  const s = await setup()
  await updateSettings(db(), { defaultTokenBudget: 750_000 })
  const id = await start(s)
  const row = await scanRow(id)
  expect(row).toMatchObject({ state: 'queued', ref: 'main', scope: { kind: 'full' }, depth: 'standard', trigger: 'manual', tokenBudget: 750_000, startedBy: s.userId, checklistId: s.checklistId })
  expect(row.models).toEqual({ profile: 'Lab, small', assess: 'Lab, small', verify: 'Lab, small' })
  expect(queued).toEqual([id])
})

test('startScan takes a token budget and selected rules', async () => {
  const s = await setup()
  const row = await scanRow(await start(s, { scope: [COOKIE], tokenBudget: 50_000, depth: 'deep' }))
  expect(row).toMatchObject({ scope: { kind: 'rules', groupIds: [COOKIE] }, tokenBudget: 50_000, depth: 'deep' })
  expect(row.models).toHaveProperty('verify')
})

test('startScan refuses a selected rule that needs documents or an interview', async () => {
  const s = await setup()
  await expect(start(s, { scope: [COOKIE, STANDARDS] })).rejects.toThrow(new RegExp(STANDARDS))
  expect(queued).toEqual([])
})

test('startScan refuses when no model is chosen for scanning', async () => {
  const s = await setup()
  setScanDeps({ ...deps(), models: undefined })
  await expect(start(s)).rejects.toThrow(RoleNotConfiguredError)
  expect(await db().select().from(scans)).toHaveLength(0)
})

test('recordResults creates a pending proposal with its evidence for each decided rule, and none for undetermined', async () => {
  const s = await setup()
  const id = await start(s)
  const out = await recordResults(db(), id, result([assessment(COOKIE), assessment(SAML, { status: 'undetermined', citations: [] })]), COMMIT)
  expect(out).toEqual({ proposals: 1, reconfirmed: 0, manualReview: 0 })
  const [p] = await proposalsFor(s.items[COOKIE]!.id)
  expect(p).toMatchObject({ scanId: id, status: 'open', confidence: 'high', state: 'pending', draftFindingDetails: 'httpOnly is false at src/server.ts line 40.' })
  expect(await db().select().from(evidence).where(eq(evidence.proposalId, p!.id))).toMatchObject([{ kind: 'code', path: 'src/server.ts', startLine: 40, endLine: 40, commitSha: COMMIT, quote: 'httpOnly: false,', verified: true, checklistItemId: null }])
  expect(await proposalsFor(s.items[SAML]!.id)).toEqual([])
  expect((await item(s.items[COOKIE]!.id)).status).toBe('not_reviewed')
})

test('a new proposal supersedes the pending one for the same rule', async () => {
  const s = await setup()
  const first = await start(s)
  await recordResults(db(), first, result([assessment(COOKIE)]), COMMIT)
  const second = await start(s)
  await recordResults(db(), second, result([assessment(COOKIE, { status: 'not_a_finding' })]), COMMIT)
  expect((await proposalsFor(s.items[COOKIE]!.id)).map((p) => [p.scanId, p.status, p.state])).toEqual([[first, 'open', 'superseded'], [second, 'not_a_finding', 'pending']])
})

test('a result that agrees with the current answer re-confirms it at this commit and needs no review', async () => {
  const s = await setup()
  await decideItem(db(), s.items[COOKIE]!.id, s.reviewer, { status: 'open', findingDetails: 'Cookie is readable.', comments: '' }, { commit: 'b'.repeat(40) })
  const before = await item(s.items[COOKIE]!.id)
  const id = await start(s)
  await recordResults(db(), id, result([assessment(COOKIE, { status: 'not_a_finding' })]), 'c'.repeat(40))
  const out = await recordResults(db(), id, result([assessment(COOKIE)]), COMMIT)
  expect(out).toEqual({ proposals: 0, reconfirmed: 1, manualReview: 0 })
  const after = await item(s.items[COOKIE]!.id)
  expect(after).toMatchObject({ status: 'open', reviewedCommit: COMMIT, findingDetails: 'Cookie is readable.', version: before.version, reviewedBy: before.reviewedBy })
  // The earlier disagreeing proposal is out of date once the scan agrees with the reviewer.
  expect((await proposalsFor(s.items[COOKIE]!.id)).map((p) => p.state)).toEqual(['superseded'])
})

test('the scan job runs the scan, keeps its events in order, records proposals and saves what it learned about the system', async () => {
  const s = await setup()
  await saveProfile(db(), s.repositoryId, { facts: { saml: { value: 'yes', locked: true } }, notes: '' }, s.userId)
  const id = await start(s)
  await runScanJob(db(), id)

  const row = await scanRow(id)
  expect(row).toMatchObject({ state: 'completed', commitSha: COMMIT, phase: 'record', tokensUsed: 1234, error: null })
  expect(row.counters).toMatchObject({ planned: 1, open: 1 })
  expect(row.finishedAt).toBeInstanceOf(Date)
  expect(row.profileSnapshot).toMatchObject({ facts: { web_ui: 'yes' } })

  const events = await db().select().from(scanEvents).where(eq(scanEvents.scanId, id)).orderBy(scanEvents.seq)
  expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1))
  expect(events.map((e) => e.kind)).toEqual(['phase', 'tool_call', 'phase', 'assessment', 'counters', 'phase', 'finished'])
  expect(events[1]).toMatchObject({ worker: 'asd-session-management', payload: { name: 'read_file' } })
  expect(events.at(-1)!.payload).toMatchObject({ state: 'completed', proposals: 1, reconfirmed: 0 })

  expect(await proposalsFor(s.items[COOKIE]!.id)).toHaveLength(1)
  expect(disposed).toBe(1)
  expect(seenInput).toMatchObject({ depth: 'standard', scope: { kind: 'full' }, workerCount: 4, budget: { limit: 2_000_000 } })
  expect(seenInput!.rules.map((r) => r.groupId)).toEqual([SAML, COOKIE, STANDARDS])
  expect(seenInput!.profile).toMatchObject({ locked: ['saml'], facts: { saml: 'yes' } })
  expect(seenInput!.treatAsCatI).toEqual([])

  const profile = await getProfile(db(), s.repositoryId)
  expect(profile.facts.web_ui).toEqual({ value: 'yes', locked: false })
  expect(profile.facts.saml).toEqual({ value: 'yes', locked: true }) // a locked fact is never overwritten by a scan
  expect(profile.notes).toBe('An Express app.')
})

test('a scan does not replace a system description a person wrote', async () => {
  const s = await setup()
  await saveProfile(db(), s.repositoryId, { facts: {}, notes: 'Written by the team.' }, s.userId)
  await runScanJob(db(), await start(s))
  expect((await getProfile(db(), s.repositoryId)).notes).toBe('Written by the team.')
})

test('a scan that fails is marked failed with a reason that holds no key, and its files are removed', async () => {
  const s = await setup()
  setScanDeps(deps({ runScan: async () => { throw new Error('connect ETIMEDOUT, Authorization: Bearer sk-live-abcdef123456') } }))
  const id = await start(s)
  await runScanJob(db(), id)
  const row = await scanRow(id)
  expect(row.state).toBe('failed')
  expect(row.error).toMatch(/ETIMEDOUT/)
  expect(row.error).not.toMatch(/sk-live/)
  expect(disposed).toBe(1)
})

test('a scan that cannot fetch the repository is marked failed', async () => {
  const s = await setup()
  setScanDeps(deps({ snapshot: async () => { throw new Error('The repository is not connected to a code host.') } }))
  const id = await start(s)
  await runScanJob(db(), id)
  expect(await scanRow(id)).toMatchObject({ state: 'failed', error: 'The repository is not connected to a code host.' })
})

test('a scan that ran out of budget keeps what it recorded', async () => {
  const s = await setup()
  setScanDeps(deps({ runScan: async () => result([assessment(COOKIE)], { state: 'budget_exhausted' }) }))
  const id = await start(s)
  await runScanJob(db(), id)
  expect((await scanRow(id)).state).toBe('budget_exhausted')
  expect(await proposalsFor(s.items[COOKIE]!.id)).toHaveLength(1)
})

test('a changed-files scan is given what changed since the last completed scan', async () => {
  const s = await setup()
  await runScanJob(db(), await start(s))
  let asked: string | null | undefined
  setScanDeps(deps({ snapshot: async (_db, _scan, since) => { asked = since; return { commit: 'd'.repeat(40), workspace: { dispose: async () => {} } as never, changedPaths: ['src/server.ts'] } } }))
  await runScanJob(db(), await start(s, { scope: 'changed' }))
  expect(asked).toBe(COMMIT)
  expect(seenInput!.scope).toMatchObject({ kind: 'changed', changedPaths: ['src/server.ts'], neverAssessed: [SAML, STANDARDS] })
})

test('a scan of selected rules does not move the commit a changed-files scan compares with', async () => {
  const s = await setup()
  await runScanJob(db(), await start(s))
  setScanDeps(deps({ snapshot: async () => ({ commit: 'e'.repeat(40), workspace: { dispose: async () => {} } as never, changedPaths: null }) }))
  const one = await start(s, { scope: [COOKIE] })
  await runScanJob(db(), one)
  expect((await scanRow(one)).state).toBe('completed')
  let asked: string | null | undefined
  setScanDeps(deps({ snapshot: async (_db, _scan, since) => { asked = since; return { commit: 'd'.repeat(40), workspace: { dispose: async () => {} } as never, changedPaths: [] } } }))
  await runScanJob(db(), await start(s, { scope: 'changed' }))
  expect(asked).toBe(COMMIT)
})

test('a changed-files scan with nothing to compare against scans everything', async () => {
  const s = await setup()
  await runScanJob(db(), await start(s, { scope: 'changed' }))
  expect(seenInput!.scope).toEqual({ kind: 'full' })
})

test('a scan interrupted while running starts again from the beginning when the worker starts', async () => {
  const s = await setup()
  const id = await start(s)
  await db().update(scans).set({ state: 'running', phase: 'assess', tokensUsed: 900 }).where(eq(scans.id, id))
  await db().insert(scanEvents).values({ scanId: id, seq: 1, kind: 'phase', payload: { phase: 'assess' } })
  const finished = await start(s)
  await db().update(scans).set({ state: 'completed' }).where(eq(scans.id, finished))
  queued = []

  expect(await resumeInterruptedScans(db())).toBe(1)
  expect(queued).toEqual([id])
  expect(await scanRow(id)).toMatchObject({ state: 'queued', phase: null, tokensUsed: 900 })
  expect(await db().select().from(scanEvents).where(eq(scanEvents.scanId, id))).toEqual([])
  await runScanJob(db(), id)
  expect((await scanRow(id)).state).toBe('completed')
  // What the first run had used is not forgotten, and the second gets what is left of the budget.
  expect((await scanRow(id)).tokensUsed).toBe(900 + result([]).tokens)
  expect(seenInput!.budget.limit).toBe((await scanRow(id)).tokenBudget - 900)
})

test('an answer is saved in full the moment a worker records it, and the page is sent only its outline', async () => {
  const s = await setup()
  const a = assessment(COOKIE)
  setScanDeps(deps({ runScan: async (_input, onEvent) => { onEvent({ kind: 'answer', assessment: a }); return result([a]) } }))
  const id = await start(s)
  await runScanJob(db(), id)
  const saved = (await db().select().from(scanEvents).where(and(eq(scanEvents.scanId, id), eq(scanEvents.kind, 'answer'))))[0]!
  expect((saved.payload as { assessment: Assessment }).assessment).toEqual(a)
  const sent = (await listScanEvents(db(), id)).events.find((e) => e.kind === 'answer')!
  expect(sent.payload).toEqual({ groupId: COOKIE, status: 'open', confidence: 'high' })
})

test('a scan cut off while running keeps its answers, and the next run is given them and does not lose their place in the log', async () => {
  const s = await setup()
  const id = await start(s)
  const a = assessment(COOKIE)
  await db().update(scans).set({ state: 'running', phase: 'assess', commitSha: COMMIT }).where(eq(scans.id, id))
  await db().insert(scanEvents).values([
    { scanId: id, seq: 1, kind: 'phase', payload: { phase: 'assess' } },
    { scanId: id, seq: 2, kind: 'answer', payload: { groupId: COOKIE, status: 'open', confidence: 'high', assessment: a } },
  ])
  expect(await resumeInterruptedScans(db())).toBe(1)
  expect((await db().select().from(scanEvents).where(eq(scanEvents.scanId, id))).map((e) => e.kind)).toEqual(['answer'])
  await runScanJob(db(), id)
  expect(seenInput?.answered).toEqual([a])
  expect((await scanRow(id)).state).toBe('completed')
  const seqs = (await db().select().from(scanEvents).where(eq(scanEvents.scanId, id))).map((e) => e.seq)
  expect(new Set(seqs).size).toBe(seqs.length)
})

test('answers kept from another commit are not reused', async () => {
  const s = await setup()
  const id = await start(s)
  await db().update(scans).set({ state: 'running', commitSha: 'b'.repeat(40) }).where(eq(scans.id, id))
  await db().insert(scanEvents).values({ scanId: id, seq: 1, kind: 'answer', payload: { groupId: COOKIE, assessment: assessment(COOKIE) } })
  await resumeInterruptedScans(db())
  await runScanJob(db(), id)
  expect(seenInput?.answered).toEqual([])
})

test('a scan of a commit an earlier scan already described is told the profile is current', async () => {
  const s = await setup()
  await runScanJob(db(), await start(s))
  expect(seenInput?.profileCurrent).toBe(false)
  await runScanJob(db(), await start(s))
  expect(seenInput?.profileCurrent).toBe(true)
  // Another commit: the code may have changed, so the system is read again.
  setScanDeps(deps({ snapshot: async () => ({ commit: 'c'.repeat(40), workspace: { dispose: async () => {} } as never, changedPaths: null }) }))
  await runScanJob(db(), await start(s))
  expect(seenInput?.profileCurrent).toBe(false)
})

test('a scan cut off a second time is marked failed instead of being run again', async () => {
  const s = await setup()
  const id = await start(s)
  await db().update(scans).set({ state: 'running' }).where(eq(scans.id, id))
  queued = []
  expect(await resumeInterruptedScans(db())).toBe(1)
  expect(queued).toEqual([id])
  // The restarted run is cut off as well, for example because the repository is too large for the container.
  await db().update(scans).set({ state: 'running' }).where(eq(scans.id, id))
  queued = []
  await resumeInterruptedScans(db())
  expect(queued).toEqual([])
  const row = await scanRow(id)
  expect(row.state).toBe('failed')
  expect(row.error).toMatch(/stopped unexpectedly twice/i)
})

test('a team that has used its monthly token limit cannot start another scan', async () => {
  const s = await setup()
  const id = await start(s)
  await db().update(scans).set({ state: 'completed', tokensUsed: 900_000 }).where(eq(scans.id, id))
  await db().update(teams).set({ monthlyTokenLimit: 1_000_000 }).where(eq(teams.id, s.teamId))
  const second = await start(s)
  await db().update(scans).set({ state: 'completed', tokensUsed: 150_000 }).where(eq(scans.id, second))
  await expect(start(s)).rejects.toThrow(/monthly token limit/i)
  // Usage from an earlier month does not count.
  await db().update(scans).set({ createdAt: new Date(Date.now() - 40 * 86_400_000) }).where(eq(scans.id, id))
  await expect(start(s)).resolves.toBeTruthy()
})

test('the job leaves a scan alone that is already finished or stopped', async () => {
  const s = await setup()
  const id = await start(s)
  await stopScan(db(), id)
  expect((await scanRow(id)).state).toBe('stopped')
  await runScanJob(db(), id)
  expect((await scanRow(id)).state).toBe('stopped')
  expect(seenInput).toBeUndefined()
})

test('stopping a running scan ends it and keeps what was recorded', async () => {
  const s = await setup()
  let started!: () => void
  const running = new Promise<void>((r) => { started = r })
  setScanDeps(deps({
    runScan: async (input) => {
      started()
      await new Promise<void>((r) => input.signal!.addEventListener('abort', () => r()))
      return result([assessment(COOKIE)], { state: 'stopped' })
    },
  }))
  const id = await start(s)
  const job = runScanJob(db(), id)
  await running
  await stopScan(db(), id)
  await job
  expect((await scanRow(id)).state).toBe('stopped')
  expect(await proposalsFor(s.items[COOKIE]!.id)).toHaveLength(1)
})

test('profiles keep one row per repository', async () => {
  const s = await setup()
  await saveProfile(db(), s.repositoryId, { facts: { pii: { value: 'yes', locked: true } }, notes: 'One.' }, s.userId)
  await saveProfile(db(), s.repositoryId, { facts: { pii: { value: 'no', locked: true } }, notes: 'Two.' }, s.userId)
  expect(await db().select().from(systemProfiles).where(and(eq(systemProfiles.repositoryId, s.repositoryId)))).toHaveLength(1)
  expect(await getProfile(db(), s.repositoryId)).toMatchObject({ notes: 'Two.', facts: { pii: { value: 'no', locked: true }, web_ui: { value: 'unknown', locked: false } } })
})

export type { ScanEvent }

test('another replica starting up leaves a scan alone while its worker is still reporting', async () => {
  const s = await setup()
  const id = await start(s)
  const now = new Date()
  await db().update(scans).set({ state: 'running', phase: 'assess', heartbeatAt: new Date(now.getTime() - 20_000) }).where(eq(scans.id, id))
  queued = []
  expect(await resumeInterruptedScans(db(), now)).toBe(0)
  expect(queued).toEqual([])
  expect(await scanRow(id)).toMatchObject({ state: 'running', phase: 'assess' })
})

test('a scan whose worker has stopped reporting is queued again', async () => {
  const s = await setup()
  const id = await start(s)
  const now = new Date()
  await db().update(scans).set({ state: 'running', heartbeatAt: new Date(now.getTime() - 4 * 60_000) }).where(eq(scans.id, id))
  queued = []
  expect(await resumeInterruptedScans(db(), now)).toBe(1)
  expect(queued).toEqual([id])
})

test('a running scan reports that it is alive from the moment it starts', async () => {
  const s = await setup()
  const id = await start(s)
  const before = Date.now()
  await runScanJob(db(), id)
  const row = await scanRow(id)
  expect(row.heartbeatAt).not.toBeNull()
  expect(row.heartbeatAt!.getTime()).toBeGreaterThanOrEqual(before - 1000)
})

test('a scan stopped from another replica is noticed by the process running it', async () => {
  const s = await setup()
  const id = await start(s)
  await db().update(scans).set({ state: 'running', heartbeatAt: new Date(0) }).where(eq(scans.id, id))
  const controller = new AbortController()
  await beat(db(), id, controller)
  expect(controller.signal.aborted).toBe(false)
  expect((await scanRow(id)).heartbeatAt!.getTime()).toBeGreaterThan(Date.now() - 5000)
  // Another replica handles the Stop request: it has no handle on the running job, so it can only mark the row.
  await db().update(scans).set({ state: 'stopped' }).where(eq(scans.id, id))
  await beat(db(), id, controller)
  expect(controller.signal.aborted).toBe(true)
})

import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { FixEmptyError, loadPack, type ScanInput, type ScanResult } from '@astra/ai'
import type { Assessment } from '@astra/core'
import { MockLanguageModelV4 } from 'ai/test'
import { eq, inArray } from 'drizzle-orm'
import { afterEach, beforeAll, expect, test } from 'vitest'
import type { ChangeRequestInput } from '../server/codehost/types'
import { checklistItems, codeHosts, evidence, fixes, proposals, repositories, scans, teams } from '../server/db/schema'
import { startBoss, stopBoss } from '../server/jobs/boss'
import { describeStep, runFixJob } from '../server/jobs/fix'
import { createChecklist, decideItem, listItems } from '../server/repos/checklists'
import { discardFix, failInterruptedFixes, FIX_QUEUE, fixDeps, getFix, recheckFix, listFixes, openFixRequest, redraftFix, refreshFixRequest, setFixDeps, startFix, type FixDeps } from '../server/repos/fixes'
import { checkFixRequests } from '../server/repos/triggers'
import { ConflictError } from '../server/utils/errors'
import { signInAs } from './helpers/app'
import { TEST_DATABASE_URL, useTestDb } from './helpers/db'
import { seedBasics, seedTeam } from './helpers/seed'

const db = useTestDb()
const COMMIT = 'b'.repeat(40)
// The fixture benchmark: V-222400 (SAML validity, high), V-222576 (session cookie), V-222653 (coding standards, not scannable).
const SAML = 'V-222400', COOKIE = 'V-222576'

let pack: Awaited<ReturnType<typeof loadPack>>
beforeAll(async () => { pack = await loadPack(path.join(import.meta.dirname, '../../../packs/asd')) })

const assessment = (groupId: string, status: Assessment['status']): Assessment => ({ groupId, status, confidence: 'high', rationale: 'r', findingDetails: status === 'open' ? 'still wrong' : '', citations: [] })
const scanResult = (assessments: Assessment[]): ScanResult => ({ state: 'completed', profileFacts: {} as ScanResult['profileFacts'], profileNotes: '', assessments, undetermined: [], reasons: {}, verify: {}, modelFailures: [], tokens: 500 })
const CHANGES = [{ path: 'src/server.ts', before: 'httpOnly: false,\n', after: 'httpOnly: true,\n' }, { path: 'test/cookie.test.ts', before: null, after: 'test()\n' }]

let queued: string[] = []
let seenScan: ScanInput | undefined
let seenDraft: { groupIds: string[]; guidance?: string; details: string[] } | undefined
let opened: ChangeRequestInput | undefined
let disposed = 0
function deps(over: Partial<FixDeps> = {}): FixDeps {
  return {
    enqueue: async (id) => { queued.push(id) },
    waiting: async () => [],
    pack: async () => pack,
    model: async () => ({ model: new MockLanguageModelV4({}), label: 'Lab, small' }),
    verifyModels: async () => ({ profile: { model: new MockLanguageModelV4({}), label: 'L' }, assess: { model: new MockLanguageModelV4({}), label: 'L' }, verify: { model: new MockLanguageModelV4({}), label: 'L' } }),
    snapshot: async () => ({ commit: COMMIT, workspace: { dispose: async () => { disposed++ } } as never }),
    draft: async (o) => {
      seenDraft = { groupIds: o.findings.map((f) => f.groupId), guidance: o.guidance, details: o.findings.map((f) => f.findingDetails) }
      return { title: 'Set the session cookie HttpOnly', summary: 'The cookie is no longer readable by scripts.', changes: CHANGES, tokens: 800 }
    },
    review: async () => ({}),
    runScan: async (input) => { seenScan = input; return scanResult([assessment(COOKIE, 'not_a_finding')]) },
    host: async () => ({
      kind: 'github',
      openChangeRequest: async (_repo: unknown, input: ChangeRequestInput) => { opened = input; return { number: 42, url: 'https://github.example/acme/app/pull/42', state: 'open', draft: true } },
      getChangeRequest: async () => ({ number: 42, url: 'https://github.example/acme/app/pull/42', state: 'merged', draft: false }),
    }) as never,
    ...over,
  }
}
afterEach(() => { setFixDeps({}); queued = []; seenScan = undefined; seenDraft = undefined; opened = undefined; disposed = 0 })

async function setup() {
  const s = await seedBasics(db())
  const [host] = await db().insert(codeHosts).values({ kind: 'github', name: 'GitHub', baseUrl: 'https://github.example', authKind: 'token' }).returning()
  await db().update(repositories).set({ codeHostId: host!.id, externalId: '1', defaultBranch: 'main' }).where(eq(repositories.id, s.repositoryId))
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  const reviewer = { userId: s.userId, role: 'reviewer' as const }
  const item = async (groupId: string) => (await listItems(db(), checklistId, {})).find((i) => i.groupId === groupId)!
  await decideItem(db(), (await item(COOKIE)).id, reviewer, { status: 'open', findingDetails: 'httpOnly is false at src/server.ts line 40.', comments: '' })
  await db().insert(evidence).values({ checklistItemId: (await item(COOKIE)).id, kind: 'code', path: 'src/server.ts', startLine: 40, endLine: 40, commitSha: COMMIT, quote: 'httpOnly: false,', verified: true })
  setFixDeps(deps())
  return { ...s, checklistId, reviewer, item }
}
const fixRow = async (id: string) => (await db().select().from(fixes).where(eq(fixes.id, id)))[0]!

test('a fix can be asked for only on Open items, and starts as a queued draft', async () => {
  const s = await setup()
  await expect(startFix(db(), { repositoryId: s.repositoryId, groupIds: [SAML] }, s.userId)).rejects.toThrow(ConflictError)
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE], guidance: 'Use the cookie helper.' }, s.userId)
  expect(queued).toEqual([id])
  expect(await fixRow(id)).toMatchObject({ state: 'drafting', groupIds: [COOKIE], guidance: 'Use the cookie helper.', createdBy: s.userId })
})

test('the job drafts the change from the accepted finding, re-assesses it, and marks it verified', async () => {
  const s = await setup()
  // Another rule whose evidence cites a file the fix changes must be re-assessed as well.
  await decideItem(db(), (await s.item(SAML)).id, s.reviewer, { status: 'not_a_finding', findingDetails: '', comments: 'Checked by hand.' })
  await db().insert(evidence).values({ checklistItemId: (await s.item(SAML)).id, kind: 'code', path: 'src/server.ts', startLine: 1, endLine: 2, commitSha: COMMIT, quote: 'x', verified: true })
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE], guidance: 'Use the cookie helper.' }, s.userId)
  setFixDeps(deps({ runScan: async (input) => { seenScan = input; return scanResult([assessment(COOKIE, 'not_a_finding'), assessment(SAML, 'not_a_finding')]) } }))
  await runFixJob(db(), id)

  expect(seenDraft).toEqual({ groupIds: [COOKIE], guidance: 'Use the cookie helper.', details: ['httpOnly is false at src/server.ts line 40.'] })
  expect(seenScan!.scope).toEqual({ kind: 'rules', groupIds: [COOKIE, SAML] })
  const row = await fixRow(id)
  expect(row).toMatchObject({ state: 'verified', baseSha: COMMIT, title: 'Set the session cookie HttpOnly', verify: { fixed: [COOKIE], worse: [], unconfirmed: [] }, tokensUsed: 1300, error: null })
  expect(row.changes).toEqual(CHANGES)
  expect(disposed).toBe(1)
  // The re-assessment is of code that is not merged: it changes nothing in the checklist.
  expect((await s.item(COOKIE)).status).toBe('open')
  expect(await db().select().from(proposals)).toEqual([])
  // It is not a scan of the repository either: a later "what changed" scan must not start from it.
  expect(await db().select().from(scans)).toEqual([])
})

test('the re-check also asks whether the reported problem is gone, and keeps why a rule stayed undecided', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  const gone = { addressed: 'yes' as const, reason: 'Line 1 sets httpOnly.', evidenceNeeded: 'A vulnerability scan report.', howToTest: ['Sign in.'] }
  let patch = ''
  setFixDeps(deps({
    review: async (o) => { patch = o.patch; o.budget.used += 50; return { [COOKIE]: gone } },
    runScan: async () => ({ ...scanResult([]), undetermined: [COOKIE], reasons: { [COOKIE]: 'budget' } }),
  }))
  await runFixJob(db(), id)
  expect(patch).toContain('+httpOnly: true,')
  expect(await fixRow(id)).toMatchObject({ state: 'verify_failed', tokensUsed: 1350, verify: { unconfirmed: [COOKIE], findings: { [COOKIE]: gone }, details: { [COOKIE]: { status: 'undetermined', reason: 'budget' } } } })
})

test('a fix that removed the reported problem is ready to open when the rule only needs evidence outside the code', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({
    review: async () => ({ [COOKIE]: { addressed: 'yes', reason: 'Line 1 sets httpOnly.', evidenceNeeded: 'A vulnerability scan report.', howToTest: [] } }),
    runScan: async () => ({ ...scanResult([]), undetermined: [COOKIE], reasons: { [COOKIE]: 'model' } }),
  }))
  await runFixJob(db(), id)
  expect(await fixRow(id)).toMatchObject({ state: 'verified', verify: { fixed: [], unconfirmed: [COOKIE] } })
  await openFixRequest(db(), id, {})
  expect(opened!.body).toMatch(/reported problem is fixed/)
})

test('a fix whose reported problem is still there is not verified', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({ review: async () => ({ [COOKIE]: { addressed: 'no', reason: 'A second cookie is still readable.', evidenceNeeded: '', howToTest: [] } }) }))
  await runFixJob(db(), id)
  expect((await fixRow(id)).state).toBe('verify_failed')
})

test('the tokens a fix uses count toward the team\'s monthly limit', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await runFixJob(db(), id)
  await db().update(teams).set({ monthlyTokenLimit: 1000 }).where(eq(teams.id, s.teamId))
  await expect(startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)).rejects.toThrow(/monthly token limit/)
  await expect(redraftFix(db(), id, '')).rejects.toThrow(/monthly token limit/)
})

test('a draft that fails part way still counts what it used, and drafting again adds to it', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({ draft: async (o) => { o.budget.used = 700; throw new Error('The provider failed.') } }))
  await runFixJob(db(), id)
  expect(await fixRow(id)).toMatchObject({ state: 'failed', tokensUsed: 700 })
  await redraftFix(db(), id, '')
  setFixDeps(deps())
  await runFixJob(db(), id)
  expect(await fixRow(id)).toMatchObject({ state: 'verified', tokensUsed: 2000 })
})

test('each re-check of a kept draft gets a full budget', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await runFixJob(db(), id)
  const limits: number[] = []
  setFixDeps(deps({ snapshot: async (_db, _repo, commit) => ({ commit: commit ?? COMMIT, workspace: recordingWorkspace().workspace }), review: async (o) => { limits.push(o.budget.limit); return {} } }))
  for (let i = 0; i < 2; i++) {
    await recheckFix(db(), id)
    await runFixJob(db(), id)
  }
  expect(limits[0]).toBeGreaterThan(0)
  expect(limits[1]).toBe(limits[0])
})

test('a fix cut off by a restart is marked failed, and one still being worked on is left alone', async () => {
  const s = await setup()
  const cut = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  const live = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  const now = new Date()
  await db().update(fixes).set({ heartbeatAt: new Date(now.getTime() - 10 * 60_000) }).where(eq(fixes.id, cut))
  await db().update(fixes).set({ heartbeatAt: new Date(now.getTime() - 5_000) }).where(eq(fixes.id, live))
  expect(await failInterruptedFixes(db(), now)).toBe(1)
  expect(await fixRow(cut)).toMatchObject({ state: 'failed', error: expect.stringMatching(/interrupted/i) })
  expect((await fixRow(live)).state).toBe('drafting')
})

test('a fix waiting behind another is not taken for one that was cut off, however long it waits', async () => {
  const s = await setup()
  const old = new Date(Date.now() - 10 * 60_000)
  const waiting = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  const recheck = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  const lost = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await db().update(fixes).set({ heartbeatAt: old }).where(inArray(fixes.id, [waiting, recheck, lost]))
  await db().update(fixes).set({ state: 'verifying', changes: CHANGES }).where(eq(fixes.id, recheck))
  queued = []
  setFixDeps(deps({ waiting: async () => [waiting, recheck] }))
  expect(await failInterruptedFixes(db())).toBe(1)
  expect(await fixRow(waiting)).toMatchObject({ state: 'drafting', error: null })
  expect(await fixRow(recheck)).toMatchObject({ state: 'verifying', error: null })
  expect((await fixRow(lost)).state).toBe('failed')
  expect(queued).toEqual([])
})

test('the job queue itself says which fixes are waiting, and stops saying so once one is picked up', async () => {
  const boss = await startBoss(TEST_DATABASE_URL)
  try {
    await boss.createQueue(FIX_QUEUE)
    const [first, second] = [randomUUID(), randomUUID()]
    setFixDeps({})
    await fixDeps().enqueue(first)
    await fixDeps().enqueue(second)
    expect((await fixDeps().waiting()).sort()).toEqual([first, second].sort())
    const [job] = await boss.fetch<{ fixId: string }>(FIX_QUEUE)
    expect(await fixDeps().waiting()).toEqual([first, second].filter((id) => id !== job!.data.fixId))
  } finally {
    await boss.deleteQueue(FIX_QUEUE)
    await stopBoss()
  }
})

/** A workspace that remembers what was written to it, for the re-check of a kept draft. */
function recordingWorkspace() {
  const written: Record<string, string | null> = {}
  return { written, workspace: { write: (p: string, c: string) => { written[p] = c }, remove: (p: string) => { written[p] = null }, dispose: async () => { disposed++ } } as never }
}

test('a re-check cut off by a restart runs again by itself on the kept draft, without drafting again', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  // The process dies in the middle of the re-check: the draft is saved, the state is verifying, the heartbeat stops.
  setFixDeps(deps({ runScan: async () => { throw new Error('gone') } }))
  await runFixJob(db(), id)
  await db().update(fixes).set({ state: 'verifying', verify: null, error: null, heartbeatAt: new Date(Date.now() - 10 * 60_000) }).where(eq(fixes.id, id))
  queued = []

  expect(await failInterruptedFixes(db())).toBe(1)
  expect(await fixRow(id)).toMatchObject({ state: 'verifying', changes: CHANGES, error: expect.stringMatching(/interrupted.*running again/i) })
  expect(queued).toEqual([id])

  const ws = recordingWorkspace()
  let askedFor: string | undefined
  let drafts = 0
  setFixDeps(deps({ snapshot: async (_db, _repo, commit) => { askedFor = commit; return { commit: commit ?? COMMIT, workspace: ws.workspace } }, draft: async () => { drafts++; throw new Error('must not draft again') } }))
  await runFixJob(db(), id)
  expect(drafts).toBe(0)
  expect(askedFor).toBe(COMMIT)
  expect(ws.written).toEqual({ 'src/server.ts': 'httpOnly: true,\n', 'test/cookie.test.ts': 'test()\n' })
  expect(await fixRow(id)).toMatchObject({ state: 'verified', verify: { fixed: [COOKIE] }, error: null, tokensUsed: 1300 })
})

test('a re-check cut off a second time keeps the draft and says the check did not finish', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await runFixJob(db(), id)
  const old = new Date(Date.now() - 10 * 60_000)
  await db().update(fixes).set({ state: 'verifying', verify: null, error: null, heartbeatAt: old }).where(eq(fixes.id, id))
  await failInterruptedFixes(db())
  await db().update(fixes).set({ heartbeatAt: old }).where(eq(fixes.id, id))
  queued = []
  await failInterruptedFixes(db())
  expect(queued).toEqual([])
  expect(await fixRow(id)).toMatchObject({ state: 'verify_failed', changes: CHANGES, verify: { fixed: [], worse: [], unconfirmed: [COOKIE] }, error: expect.stringMatching(/re-check.*did not finish/i) })
})

test('a re-check that fails keeps the draft, and the re-check alone can be run again', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({ runScan: async () => { throw new Error('The provider did not answer.') } }))
  await runFixJob(db(), id)
  expect(await fixRow(id)).toMatchObject({ state: 'verify_failed', changes: CHANGES, verify: { unconfirmed: [COOKIE] }, error: expect.stringMatching(/re-check did not finish.*provider did not answer/i) })

  queued = []
  const ws = recordingWorkspace()
  setFixDeps(deps({ snapshot: async (_db, _repo, commit) => ({ commit: commit ?? COMMIT, workspace: ws.workspace }), draft: async () => { throw new Error('must not draft again') } }))
  await recheckFix(db(), id)
  expect(queued).toEqual([id])
  expect(await fixRow(id)).toMatchObject({ state: 'verifying', verify: null, error: null })
  await runFixJob(db(), id)
  expect(await fixRow(id)).toMatchObject({ state: 'verified', changes: CHANGES })

  // A draft left as failed by an older version, with its changes kept, can be re-checked too. One with no changes cannot.
  await db().update(fixes).set({ state: 'failed', error: 'Drafting was interrupted by a restart. Draft it again.' }).where(eq(fixes.id, id))
  await recheckFix(db(), id)
  expect((await fixRow(id)).state).toBe('verifying')
  await db().update(fixes).set({ state: 'failed', changes: [] }).where(eq(fixes.id, id))
  await expect(recheckFix(db(), id)).rejects.toThrow(ConflictError)
})

test('the re-check reads only passing rules that rest on a changed file, and keeps each rule\'s reason and evidence', async () => {
  const s = await setup()
  // SAML rests on the changed file but is Not applicable on the checklist: the change cannot make it worse.
  await decideItem(db(), (await s.item(SAML)).id, s.reviewer, { status: 'not_applicable', findingDetails: '', comments: 'No SAML here.' })
  await db().insert(evidence).values({ checklistItemId: (await s.item(SAML)).id, kind: 'code', path: 'src/server.ts', startLine: 1, endLine: 2, commitSha: COMMIT, quote: 'x', verified: true })
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  const reply: Assessment = { groupId: COOKIE, status: 'open', confidence: 'medium', rationale: 'The flag is set, but a second cookie is still readable.', findingDetails: 'sid2 lacks HttpOnly.', citations: [{ path: 'src/server.ts', startLine: 44, endLine: 45, quote: 'sid2' }] }
  setFixDeps(deps({ runScan: async (input) => { seenScan = input; return scanResult([reply, assessment(SAML, 'open')]) } }))
  await runFixJob(db(), id)
  expect(seenScan!.scope).toEqual({ kind: 'rules', groupIds: [COOKIE] })
  const row = await fixRow(id)
  expect(row).toMatchObject({ state: 'verify_failed', verify: { fixed: [], worse: [], unconfirmed: [COOKIE], checked: [COOKIE] } })
  expect((row.verify as { details: Record<string, unknown> }).details[COOKIE]).toEqual({
    status: 'open', was: 'open', confidence: 'medium', rationale: 'The flag is set, but a second cookie is still readable.', findingDetails: 'sid2 lacks HttpOnly.',
    citations: [{ path: 'src/server.ts', startLine: 44, endLine: 45 }],
  })
})

test('a rule the re-check could not answer says so', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({ runScan: async () => ({ ...scanResult([]), undetermined: [COOKIE], reasons: { [COOKIE]: 'budget' } }) }))
  await runFixJob(db(), id)
  expect((await fixRow(id)).verify).toMatchObject({ unconfirmed: [COOKIE], details: { [COOKIE]: { status: 'undetermined', was: 'open', rationale: expect.stringMatching(/token budget/i) } } })
})

test('a fix is not verified when the rule is still open, or when another rule gets worse', async () => {
  const s = await setup()
  await decideItem(db(), (await s.item(SAML)).id, s.reviewer, { status: 'not_a_finding', findingDetails: '', comments: 'Checked by hand.' })
  await db().insert(evidence).values({ checklistItemId: (await s.item(SAML)).id, kind: 'code', path: 'src/server.ts', startLine: 1, endLine: 2, commitSha: COMMIT, quote: 'x', verified: true })
  const still = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({ runScan: async () => scanResult([assessment(COOKIE, 'open'), assessment(SAML, 'not_a_finding')]) }))
  await runFixJob(db(), still)
  expect(await fixRow(still)).toMatchObject({ state: 'verify_failed', verify: { fixed: [], worse: [], unconfirmed: [COOKIE] } })

  const worse = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({ runScan: async () => scanResult([assessment(COOKIE, 'not_a_finding'), assessment(SAML, 'open')]) }))
  await runFixJob(db(), worse)
  expect(await fixRow(worse)).toMatchObject({ state: 'verify_failed', verify: { fixed: [COOKIE], worse: [SAML], unconfirmed: [] } })
})

test('a draft that changes nothing, or a provider failure, ends as failed with the reason', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({ draft: async () => { throw new FixEmptyError('The cookie is already HttpOnly at this commit.') } }))
  await runFixJob(db(), id)
  expect(await fixRow(id)).toMatchObject({ state: 'failed', error: 'The cookie is already HttpOnly at this commit.' })
  expect(disposed).toBe(1)

  const second = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({ draft: async () => { throw new Error('Authorization: Bearer sk-proj-abc123SECRETxyz789 was rejected') } }))
  await runFixJob(db(), second)
  const row = await fixRow(second)
  expect(row.state).toBe('failed')
  expect(row.error).not.toContain('sk-proj-abc123SECRETxyz789')
})

test('opening the request creates a draft on a new branch from the drafted commit and leaves the item alone', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await expect(openFixRequest(db(), id, {})).rejects.toThrow(ConflictError) // not drafted yet
  await runFixJob(db(), id)
  const view = await openFixRequest(db(), id, {})
  expect(opened).toMatchObject({
    branch: 'stig/V-222576-set-the-session-cookie-httponly', base: 'main', baseSha: COMMIT, title: 'Set the session cookie HttpOnly', draft: true, labels: ['stig'],
    files: [{ path: 'src/server.ts', content: 'httpOnly: true,\n', existed: true }, { path: 'test/cookie.test.ts', content: 'test()\n', existed: false }],
  })
  expect(opened!.body.startsWith('**V-222576**')).toBe(true)
  expect(view).toMatchObject({ state: 'pr_open', prNumber: 42, prUrl: 'https://github.example/acme/app/pull/42', branch: 'stig/V-222576-set-the-session-cookie-httponly', requestName: 'pull request' })
  expect((await s.item(COOKIE)).status).toBe('open')
  await expect(openFixRequest(db(), id, {})).rejects.toThrow(ConflictError) // only once
})

test('a fix that was not confirmed is opened only when the person says so', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  setFixDeps(deps({ runScan: async () => scanResult([assessment(COOKIE, 'open')]) }))
  await runFixJob(db(), id)
  await expect(openFixRequest(db(), id, {})).rejects.toThrow(/not confirmed/i)
  expect(opened).toBeUndefined()
  await openFixRequest(db(), id, { evenIfUnconfirmed: true })
  expect(opened!.body).toMatch(/did not confirm/i)
})

test('a redraft keeps the fix and runs again with the new guidance; a discarded fix is finished', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await runFixJob(db(), id)
  queued = []
  await redraftFix(db(), id, 'Also set SameSite.')
  expect(queued).toEqual([id])
  expect(await fixRow(id)).toMatchObject({ state: 'drafting', guidance: 'Also set SameSite.', changes: [], verify: null, error: null })
  await runFixJob(db(), id)
  expect(seenDraft!.guidance).toBe('Also set SameSite.')
  await discardFix(db(), id)
  expect((await fixRow(id)).state).toBe('discarded')
  await expect(redraftFix(db(), id, 'again')).rejects.toThrow(ConflictError)
  await expect(openFixRequest(db(), id, {})).rejects.toThrow(ConflictError)
})

test('an open request is noticed when it merges', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await runFixJob(db(), id)
  await openFixRequest(db(), id, {})
  expect((await refreshFixRequest(db(), id)).state).toBe('merged')
  // Merging does not change the checklist either: the next scan of the merged commit proposes the new answer.
  expect((await s.item(COOKIE)).status).toBe('open')
})

test('the review screen gets each file as the lines that change, not as two whole files', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await runFixJob(db(), id)
  const view = (await getFix(db(), id))!
  expect(view.changes).toEqual([
    { path: 'src/server.ts', kind: 'changed', added: 1, removed: 1, hunks: [{ at: 1, lines: [{ sign: '-', text: 'httpOnly: false,' }, { sign: '+', text: 'httpOnly: true,' }] }] },
    { path: 'test/cookie.test.ts', kind: 'new', added: 1, removed: 0, hunks: [{ at: 1, lines: [{ sign: '+', text: 'test()' }] }] },
  ])
})

test('a drafted fix can be taken as a patch by anyone who can read it, and says whether a request can be opened', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await runFixJob(db(), id)

  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const patch = await viewer.send('GET', `/api/fixes/${id}/patch`)
  expect(patch.status).toBe(200)
  expect(String(patch.body)).toContain('diff --git a/src/server.ts b/src/server.ts')
  expect(String(patch.body)).toContain('+httpOnly: true,')
  expect(String(patch.body)).toContain('new file mode 100644')
  const outsider = await signInAs(db(), { teams: { [await seedTeam(db(), 'Elsewhere')]: 'lead' } })
  expect((await outsider.send('GET', `/api/fixes/${id}/patch`)).status).toBe(404)

  await db().update(codeHosts).set({ capabilities: { read: true, write: false } })
  expect((await getFix(db(), id))!.canOpen).toBe(false)
  await db().update(codeHosts).set({ capabilities: { read: true, write: true } })
  expect((await getFix(db(), id))!.canOpen).toBe(true)
})

test('the screens say merge request for a GitLab repository', async () => {
  const s = await setup()
  await db().update(codeHosts).set({ kind: 'gitlab' })
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  expect((await getFix(db(), id))!.requestName).toBe('merge request')
  expect((await listFixes(db(), s.repositoryId))[0]!.requestName).toBe('merge request')
})

test('the list can be narrowed to one rule, and names the request before any fix exists', async () => {
  const s = await setup()
  await db().update(codeHosts).set({ kind: 'gitlab' })
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const list = async (groupId?: string) => (await viewer.send('GET', `/api/fixes?repositoryId=${s.repositoryId}${groupId ? `&groupId=${groupId}` : ''}`)).body
  expect(await list()).toEqual({ requestName: 'merge request', fixes: [] })
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  expect((await list(COOKIE)).fixes.map((f: { id: string }) => f.id)).toEqual([id])
  expect((await list(SAML)).fixes).toEqual([])
})

test('fixes belong to a team: reviewers of the team work with them, viewers and other teams do not', async () => {
  const s = await setup()
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const created = await reviewer.send('POST', '/api/fixes', { repositoryId: s.repositoryId, groupIds: [COOKIE] })
  expect(created.status).toBe(200)
  const id = created.body.id as string
  expect((await reviewer.send('GET', `/api/fixes?repositoryId=${s.repositoryId}`)).body.fixes).toHaveLength(1)

  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  expect((await viewer.send('GET', `/api/fixes/${id}`)).status).toBe(200)
  expect((await viewer.send('POST', '/api/fixes', { repositoryId: s.repositoryId, groupIds: [COOKIE] })).status).toBe(403)
  expect((await viewer.send('POST', `/api/fixes/${id}/discard`, {})).status).toBe(403)

  const outsider = await signInAs(db(), { teams: { [await seedTeam(db(), 'Other')]: 'lead' } })
  expect((await outsider.send('GET', `/api/fixes/${id}`)).status).toBe(404)
  expect((await outsider.send('POST', `/api/fixes/${id}/open-pr`, {})).status).toBe(404)
  expect((await outsider.send('GET', `/api/fixes?repositoryId=${s.repositoryId}`)).status).toBe(404)

  await runFixJob(db(), id)
  const openedReply = await reviewer.send('POST', `/api/fixes/${id}/open-pr`, {})
  expect(openedReply.status).toBe(200)
  expect(openedReply.body.prNumber).toBe(42)
  expect((await db().select().from(checklistItems).where(eq(checklistItems.status, 'open'))).length).toBe(1)
})

test('a fix says what is being done on it while it is drafted and re-checked, and nothing once it is done', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  expect((await fixRow(id)).progress).toMatchObject({ step: 'queued' })
  const startedAt = ((await fixRow(id)).progress as { startedAt: string }).startedAt
  const seen: Record<string, unknown> = {}
  const settle = () => new Promise((r) => setTimeout(r, 1200))
  setFixDeps(deps({
    draft: async (o) => {
      o.onEvent!({ kind: 'tool_call', name: 'read_file', summary: 'read_file {"path":"src/server.ts","start_line":1}' })
      await settle()
      seen.draft = (await fixRow(id)).progress
      return { title: 'T', summary: 'S', changes: CHANGES, tokens: 1 }
    },
    runScan: async (_input, onEvent) => {
      seen.check = (await fixRow(id)).progress
      onEvent({ kind: 'counters', counters: { planned: 1, answered: 1, assessed: 0, open: 0, notAFinding: 0, notApplicable: 0, undetermined: 0, tokens: 1 } })
      await settle()
      seen.answered = (await fixRow(id)).progress
      return scanResult([assessment(COOKIE, 'not_a_finding')])
    },
  }))
  await runFixJob(db(), id)
  expect(seen.draft).toEqual({ step: 'draft', startedAt, doing: 'Reading src/server.ts' })
  expect(seen.check).toEqual({ step: 'check', startedAt, planned: 1, answered: 0 })
  expect(seen.answered).toMatchObject({ step: 'check', planned: 1, answered: 1 })
  expect(await fixRow(id)).toMatchObject({ state: 'verified', progress: null })
})

test('a step shown to people carries the file path and none of the file', () => {
  expect(describeStep({ kind: 'tool_call', name: 'write_file', summary: 'write_file {"path":"src/a.ts","content":"const password = 1"}' })).toBe('Changing src/a.ts')
  expect(describeStep({ kind: 'tool_call', name: 'write_file', summary: 'write_file {"content":"const password' })).toBe('Changing a file')
  expect(describeStep({ kind: 'tool_result', name: 'read_file', summary: 'const password = 1' })).toBeNull()
})

test('opening a request shows as under way until the code host answers, and running work is listed for the team only', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const reader = await signInAs(db(), { teams: { [s.teamId]: 'report_reader' } })
  const outsider = await signInAs(db(), { teams: { [await seedTeam(db(), 'Away')]: 'lead' } })
  const fixesOf = async (c: typeof reviewer) => (await c.get('/api/running')).body.fixes as { id: string; state: string }[]
  expect(await fixesOf(reviewer)).toMatchObject([{ id, state: 'drafting' }])
  expect(await fixesOf(reader)).toEqual([])
  expect(await fixesOf(outsider)).toEqual([])
  await runFixJob(db(), id)
  expect(await fixesOf(reviewer)).toEqual([])

  let during: unknown
  setFixDeps(deps({ host: async () => ({ openChangeRequest: async () => {
    during = (await fixesOf(reviewer))[0]
    throw new Error('The host said no.')
  } }) as never }))
  await expect(openFixRequest(db(), id, {})).rejects.toThrow('The host said no.')
  expect(during).toMatchObject({ id, state: 'pr_open', prNumber: null, progress: { step: 'open' } })
  expect(await fixRow(id)).toMatchObject({ state: 'verified', progress: null })
})

test('a request whose opening was cut off goes back to being a draft', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await runFixJob(db(), id)
  await db().update(fixes).set({ state: 'pr_open', heartbeatAt: new Date(Date.now() - 10 * 60_000) }).where(eq(fixes.id, id))
  expect(await failInterruptedFixes(db())).toBe(1)
  expect(await fixRow(id)).toMatchObject({ state: 'verified', progress: null })
})

test('where webhooks do not arrive, or have stopped arriving, the scheduled check notices that an opened request has merged', async () => {
  const s = await setup()
  const id = await startFix(db(), { repositoryId: s.repositoryId, groupIds: [COOKIE] }, s.userId)
  await runFixJob(db(), id)
  await openFixRequest(db(), id, {})
  // Also on a connection that has received webhooks: they may have stopped.
  await db().update(codeHosts).set({ webhookMode: 'webhook' })
  expect(await checkFixRequests(db())).toBe(1)
  expect((await fixRow(id)).state).toBe('merged')
  expect(await checkFixRequests(db())).toBe(0)
})

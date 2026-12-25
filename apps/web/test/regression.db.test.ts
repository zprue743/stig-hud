import path from 'node:path'
import { FACTS, loadPack, type Fact, type FactValue, type ScanResult } from '@astra/ai'
import type { Assessment, Regression } from '@astra/core'
import { MockLanguageModelV4 } from 'ai/test'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { compareCommits } from '../server/codehost/compare'
import { CodeHostError, type CodeHost, type Comparison } from '../server/codehost/types'
import { itemEvents, proposals } from '../server/db/schema'
import { createChecklist, decideItem, listItems } from '../server/repos/checklists'
import { acceptProposal, pendingProposals } from '../server/repos/proposals'
import { recordResults, setScanDeps, startScan } from '../server/repos/scans'
import { useTestDb } from './helpers/db'
import { seedBasics } from './helpers/seed'

const db = useTestDb()
const BEFORE = 'a'.repeat(40), AFTER = 'b'.repeat(40)
const COOKIE = 'V-222576', STANDARDS = 'V-222653'

let pack: Awaited<ReturnType<typeof loadPack>>
beforeAll(async () => { pack = await loadPack(path.join(import.meta.dirname, '../../../packs/asd')) })
afterEach(() => setScanDeps({}))

const facts = () => Object.fromEntries(FACTS.map((f) => [f, 'unknown'])) as Record<Fact, FactValue>
const code = { path: 'src/server.ts', startLine: 40, endLine: 40, quote: 'httpOnly: true,' }
const a = (groupId: string, over: Partial<Assessment> = {}): Assessment => ({ groupId, status: 'not_a_finding', confidence: 'high', rationale: 'Read the session setup.', findingDetails: 'The cookie is HttpOnly.', citations: [code], ...over })
const result = (assessments: Assessment[]): ScanResult => ({ state: 'completed', profileFacts: facts(), profileNotes: '', assessments, undetermined: [], reasons: {}, verify: {}, modelFailures: [], tokens: 10 })
const open = (groupId: string, over: Partial<Assessment> = {}) => a(groupId, { status: 'open', findingDetails: 'The cookie can be read by scripts.', ...over })
const touched = (files: string[]) => async () => ({ changedFiles: files, commits: [{ sha: 'c1', author: 'R. Alvarez', date: '2026-12-01T10:00:00Z', message: 'Loosen the cookie (#31)', prNumber: 31, files }] })

/** A checklist where the cookie rule was scanned and accepted as Not a finding at the BEFORE commit. */
async function setup() {
  const s = await seedBasics(db())
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  const items = Object.fromEntries((await listItems(db(), checklistId, {})).map((i) => [i.groupId, i]))
  const m = { model: new MockLanguageModelV4({}), label: 'Lab, small' }
  setScanDeps({ enqueue: async () => {}, pack: async () => pack, models: async () => ({ profile: m, assess: m, verify: m }) })
  const scanId = await startScan(db(), { repositoryId: s.repositoryId, ref: 'main', scope: 'full', depth: 'standard', trigger: 'manual' }, s.userId)
  const reviewer = { userId: s.userId, role: 'reviewer' as const }
  await recordResults(db(), scanId, result([a(COOKIE)]), BEFORE)
  await acceptProposal(db(), (await pendingProposals(db(), checklistId))[0]!.id, reviewer)
  const proposalOf = async (groupId: string) => (await db().select().from(proposals).where(eq(proposals.checklistItemId, items[groupId]!.id)).orderBy(proposals.createdAt, proposals.id)).at(-1)!
  return { ...s, checklistId, items, scanId, reviewer, proposalOf }
}

test('an Open proposal for a rule that was Not a finding carries what changed; other proposals carry nothing', async () => {
  const s = await setup()
  await recordResults(db(), s.scanId, result([open(COOKIE), open(STANDARDS)]), AFTER, { compare: touched(['src/server.ts', 'README.md']), pack })
  const r = (await s.proposalOf(COOKIE)).regression as Regression & { compared: boolean }
  expect(r).toMatchObject({ causes: ['code_changed'], relevantFiles: ['src/server.ts'], fromCommit: BEFORE, toCommit: AFTER, compared: true })
  expect(r.commits).toEqual([expect.objectContaining({ sha: 'c1', prNumber: 31 })])
  expect((await s.proposalOf(STANDARDS)).regression).toBeNull()
})

test('the commits are compared from the commit the earlier answer was made against', async () => {
  const s = await setup()
  const asked: string[][] = []
  await recordResults(db(), s.scanId, result([open(COOKIE)]), AFTER, { compare: async (from, to) => { asked.push([from, to]); return { changedFiles: [], commits: [] } }, pack })
  expect(asked).toEqual([[BEFORE, AFTER]])
})

test('when nothing relevant changed the proposal says so and its confidence is at most medium', async () => {
  const s = await setup()
  await recordResults(db(), s.scanId, result([open(COOKIE)]), AFTER, { compare: touched(['README.md']), pack })
  const p = await s.proposalOf(COOKIE)
  expect(p.regression).toMatchObject({ causes: ['nothing_relevant_changed'], commits: [] })
  expect(p.confidence).toBe('medium')
})

test('when the commits cannot be compared the proposal says that instead of claiming nothing changed, and keeps its confidence', async () => {
  const s = await setup()
  await recordResults(db(), s.scanId, result([open(COOKIE)]), AFTER, { compare: async () => { throw new CodeHostError('unreachable', 'down') }, pack })
  const p = await s.proposalOf(COOKIE)
  expect(p.regression).toMatchObject({ compared: false, causes: ['nothing_relevant_changed'] })
  expect(p.confidence).toBe('high')
})

test('a rescan of the same commit knows the code did not change without asking the code host', async () => {
  const s = await setup()
  let called = 0
  await recordResults(db(), s.scanId, result([open(COOKIE)]), BEFORE, { compare: async () => { called++; return { changedFiles: [], commits: [] } }, pack })
  expect(called).toBe(0)
  const p = await s.proposalOf(COOKIE)
  expect(p.regression).toMatchObject({ compared: true, causes: ['nothing_relevant_changed'] })
  expect(p.confidence).toBe('medium')
})

test('an answer set by hand has no commit to compare from, so the commits are not compared', async () => {
  const s = await setup()
  await decideItem(db(), s.items[STANDARDS]!.id, s.reviewer, { status: 'not_a_finding', findingDetails: '', comments: 'Checked the coding standard by hand.' })
  let called = 0
  await recordResults(db(), s.scanId, result([open(STANDARDS)]), AFTER, { compare: async () => { called++; return { changedFiles: [], commits: [] } }, pack })
  expect(called).toBe(0)
  expect((await s.proposalOf(STANDARDS)).regression).toMatchObject({ compared: false, fromCommit: '' })
})

test('accepting a regression keeps the explanation in the rule history', async () => {
  const s = await setup()
  await recordResults(db(), s.scanId, result([open(COOKIE)]), AFTER, { compare: touched(['src/server.ts']), pack })
  await acceptProposal(db(), (await s.proposalOf(COOKIE)).id, s.reviewer)
  const accepted = (await db().select().from(itemEvents).where(eq(itemEvents.checklistItemId, s.items[COOKIE]!.id)).orderBy(itemEvents.at, itemEvents.id)).filter((e) => (e.payload as { via?: string }).via === 'proposal_accepted').at(-1)!
  expect((accepted.payload as { regression: Regression }).regression).toMatchObject({ causes: ['code_changed'], toCommit: AFTER })
})

test('compareCommits turns a host comparison into changed files and commits with their pull request numbers', async () => {
  const comparison: Comparison = {
    incomplete: false,
    files: [{ path: 'src/server.ts', status: 'modified' }, { path: 'old.ts', status: 'removed' }],
    commits: [
      { sha: 'c1', author: 'R. Alvarez', date: '2026-12-01T10:00:00Z', message: 'Merge pull request #212 from acme/fix', paths: ['src/server.ts'] },
      { sha: 'c2', author: 'R. Alvarez', date: '2026-12-02T10:00:00Z', message: 'Remove the old module (#213)', paths: ['old.ts'] },
      { sha: 'c3', author: 'R. Alvarez', date: '2026-12-03T10:00:00Z', message: 'Direct push', paths: [] },
    ],
  }
  const host = { compare: async () => comparison } as unknown as CodeHost
  const out = await compareCommits(host, { codeHostId: 'h', externalId: '1', fullPath: 'acme/api' }, 'aaa', 'bbb')
  expect(out.changedFiles).toEqual(['src/server.ts', 'old.ts'])
  expect(out.commits.map((c) => [c.sha, c.prNumber, c.files])).toEqual([['c1', 212, ['src/server.ts']], ['c2', 213, ['old.ts']], ['c3', null, []]])
})

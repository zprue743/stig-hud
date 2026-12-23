import path from 'node:path'
import { FACTS, loadPack, type Fact, type FactValue, type ScanResult } from '@astra/ai'
import type { Assessment } from '@astra/core'
import { MockLanguageModelV4 } from 'ai/test'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { checklistItems, evidence, itemEvents, proposals } from '../server/db/schema'
import { createChecklist, decideItem, listItems } from '../server/repos/checklists'
import { acceptProposal, bulkAccept, ConfirmationRequiredError, pendingProposals, rejectProposal } from '../server/repos/proposals'
import { recordResults, setScanDeps, startScan } from '../server/repos/scans'
import { ConflictError, ForbiddenError } from '../server/utils/errors'
import { useTestDb } from './helpers/db'
import { seedBasics } from './helpers/seed'

const db = useTestDb()
const COMMIT = 'a'.repeat(40)
// V-222400 is CAT I in the fixture benchmark; the other two are CAT II.
const CAT1 = 'V-222400', COOKIE = 'V-222576', STANDARDS = 'V-222653'

let pack: Awaited<ReturnType<typeof loadPack>>
beforeAll(async () => { pack = await loadPack(path.join(import.meta.dirname, '../../../packs/asd')) })
afterEach(() => setScanDeps({}))

const facts = () => Object.fromEntries(FACTS.map((f) => [f, 'unknown'])) as Record<Fact, FactValue>
const code = { path: 'src/server.ts', startLine: 40, endLine: 40, quote: 'httpOnly: true,' }
const a = (groupId: string, over: Partial<Assessment> = {}): Assessment => ({ groupId, status: 'not_a_finding', confidence: 'high', rationale: 'Read the session setup.', findingDetails: 'The cookie is HttpOnly at src/server.ts line 40.', citations: [code], ...over })
const result = (assessments: Assessment[], verify: ScanResult['verify'] = {}): ScanResult => ({ state: 'completed', profileFacts: facts(), profileNotes: '', assessments, undetermined: [], reasons: {}, verify, modelFailures: [], tokens: 10 })
const agreed = { ran: true, agreed: true }

async function setup() {
  const s = await seedBasics(db())
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  const items = Object.fromEntries((await listItems(db(), checklistId, {})).map((i) => [i.groupId, i]))
  const m = { model: new MockLanguageModelV4({}), label: 'Lab, small' }
  setScanDeps({ enqueue: async () => {}, pack: async () => pack, models: async () => ({ profile: m, assess: m, verify: m }) })
  const scanId = await startScan(db(), { repositoryId: s.repositoryId, ref: 'main', scope: 'full', depth: 'standard', trigger: 'manual' }, s.userId)
  const record = (assessments: Assessment[], verify: ScanResult['verify'] = {}) => recordResults(db(), scanId, result(assessments, verify), COMMIT)
  return { ...s, checklistId, items, scanId, record, reviewer: { userId: s.userId, role: 'reviewer' as const }, viewer: { userId: s.userId, role: 'viewer' as const } }
}
const item = async (id: string) => (await db().select().from(checklistItems).where(eq(checklistItems.id, id)))[0]!
const proposalsFor = (itemId: string) => db().select().from(proposals).where(eq(proposals.checklistItemId, itemId)).orderBy(proposals.createdAt, proposals.id)
const events = async (itemId: string) => db().select().from(itemEvents).where(eq(itemEvents.checklistItemId, itemId)).orderBy(itemEvents.at, itemEvents.id)

test('Not a finding on a CAT I rule becomes a proposal only when confidence is high, code is cited and the second review agreed', async () => {
  const s = await setup()
  expect(await s.record([a(CAT1)], { [CAT1]: agreed })).toEqual({ proposals: 1, reconfirmed: 0, manualReview: 0 })
  const [p] = await proposalsFor(s.items[CAT1]!.id)
  expect(p).toMatchObject({ status: 'not_a_finding', state: 'pending', flags: { catI: true } })
  expect((await item(s.items[CAT1]!.id)).needsDecision).toBe(false)
})

test('otherwise no proposal is made: the item is flagged for a person, with the reasons and the model\'s notes', async () => {
  const s = await setup()
  expect(await s.record([a(CAT1, { confidence: 'medium' })])).toEqual({ proposals: 0, reconfirmed: 0, manualReview: 1 })
  expect(await proposalsFor(s.items[CAT1]!.id)).toEqual([])
  const row = await item(s.items[CAT1]!.id)
  expect(row).toMatchObject({ status: 'not_reviewed', needsDecision: true })
  expect(row.decisionReason).toMatch(/confidence was not high/)
  expect(row.decisionReason).toMatch(/second review did not run/)
  expect(row.version).toBe(s.items[CAT1]!.version + 1)
  const ev = (await events(s.items[CAT1]!.id)).at(-1)!
  expect(ev).toMatchObject({ actor: 'scan', kind: 'scan_needs_decision' })
  expect(ev.payload).toMatchObject({ scanId: s.scanId, status: 'not_a_finding', confidence: 'medium', reasons: ['not_high_confidence', 'verify_pass_missing'], rationale: 'Read the session setup.', findingDetails: 'The cookie is HttpOnly at src/server.ts line 40.', citations: [{ path: 'src/server.ts', startLine: 40 }], commit: COMMIT })
})

test('a second review that disagreed blocks the proposal', async () => {
  const s = await setup()
  await s.record([a(CAT1)], { [CAT1]: { ran: true, agreed: false } })
  expect(await proposalsFor(s.items[CAT1]!.id)).toEqual([])
  expect((await item(s.items[CAT1]!.id)).decisionReason).toMatch(/second review disagreed/)
})

test('a rule raised to CAT I by the team is guarded, and one lowered from CAT I still is', async () => {
  const s = await setup()
  await db().update(checklistItems).set({ severityOverride: 'high', overrideJustification: 'Internet facing.' }).where(eq(checklistItems.id, s.items[COOKIE]!.id))
  await db().update(checklistItems).set({ severityOverride: 'low', overrideJustification: 'Compensating control.' }).where(eq(checklistItems.id, s.items[CAT1]!.id))
  expect(await s.record([a(COOKIE), a(CAT1)])).toMatchObject({ proposals: 0, manualReview: 2 })
})

test('Open and Not applicable on a CAT I rule, and anything on other rules, are proposed as usual', async () => {
  const s = await setup()
  expect(await s.record([a(CAT1, { status: 'open', confidence: 'low' }), a(COOKIE, { confidence: 'low' })])).toMatchObject({ proposals: 2, manualReview: 0 })
  expect((await proposalsFor(s.items[CAT1]!.id))[0]!.flags).toEqual({ needsCloserLook: true })
  expect((await proposalsFor(s.items[COOKIE]!.id))[0]!.flags).toEqual({})
})

test('a later scan that can make the proposal clears the flag', async () => {
  const s = await setup()
  await s.record([a(CAT1, { confidence: 'low' })])
  await s.record([a(CAT1)], { [CAT1]: agreed })
  expect(await item(s.items[CAT1]!.id)).toMatchObject({ needsDecision: false, decisionReason: '' })
  expect(await proposalsFor(s.items[CAT1]!.id)).toHaveLength(1)
})

test('deciding an item by hand clears the flag', async () => {
  const s = await setup()
  await s.record([a(CAT1, { confidence: 'low' })])
  await decideItem(db(), s.items[CAT1]!.id, s.reviewer, { status: 'not_a_finding', findingDetails: '', comments: 'Checked with the identity team.' })
  expect(await item(s.items[CAT1]!.id)).toMatchObject({ status: 'not_a_finding', needsDecision: false, decisionReason: '' })
})

test('accepting a proposal sets the status, copies the finding details and evidence, and records the commit', async () => {
  const s = await setup()
  await db().update(checklistItems).set({ severityOverride: 'low', overrideJustification: 'Internal only.' }).where(eq(checklistItems.id, s.items[COOKIE]!.id))
  await s.record([a(COOKIE, { status: 'open', findingDetails: 'httpOnly is false.' })])
  const [p] = await proposalsFor(s.items[COOKIE]!.id)
  await acceptProposal(db(), p!.id, s.reviewer)
  expect(await item(s.items[COOKIE]!.id)).toMatchObject({ status: 'open', findingDetails: 'httpOnly is false.', reviewedCommit: COMMIT, reviewedBy: s.userId, decidedManually: false, severityOverride: 'low', overrideJustification: 'Internal only.' })
  expect(await db().select().from(evidence).where(eq(evidence.checklistItemId, s.items[COOKIE]!.id))).toMatchObject([{ kind: 'code', path: 'src/server.ts', startLine: 40, commitSha: COMMIT, verified: true, proposalId: null, addedBy: s.userId }])
  expect((await proposalsFor(s.items[COOKIE]!.id))[0]!.state).toBe('accepted')
  const ev = (await events(s.items[COOKIE]!.id)).at(-1)!
  expect(ev).toMatchObject({ kind: 'status_changed', actor: s.userId })
  expect(ev.payload).toMatchObject({ proposalId: p!.id, scanId: s.scanId, from: 'not_reviewed', to: 'open', manual: false, via: 'proposal_accepted' })
})

test('a reviewer can edit the finding details and comments while accepting', async () => {
  const s = await setup()
  await s.record([a(COOKIE, { status: 'not_applicable', citations: [] })])
  const [p] = await proposalsFor(s.items[COOKIE]!.id)
  await acceptProposal(db(), p!.id, s.reviewer, { findingDetails: 'No session cookie is issued.', comments: 'Tokens only.' })
  expect(await item(s.items[COOKIE]!.id)).toMatchObject({ status: 'not_applicable', findingDetails: 'No session cookie is issued.', comments: 'Tokens only.' })
})

test('Not applicable accepted without a comment uses the scan\'s reason as the comment', async () => {
  const s = await setup()
  await s.record([a(COOKIE, { status: 'not_applicable', citations: [], rationale: 'The system profile records that web_ui is no.' })])
  await acceptProposal(db(), (await proposalsFor(s.items[COOKIE]!.id))[0]!.id, s.reviewer)
  expect((await item(s.items[COOKIE]!.id)).comments).toBe('The system profile records that web_ui is no.')
})

test('accepting Not a finding on a CAT I rule needs an explicit confirmation, which is recorded', async () => {
  const s = await setup()
  await s.record([a(CAT1)], { [CAT1]: agreed })
  const [p] = await proposalsFor(s.items[CAT1]!.id)
  await expect(acceptProposal(db(), p!.id, s.reviewer)).rejects.toThrow(ConfirmationRequiredError)
  expect((await item(s.items[CAT1]!.id)).status).toBe('not_reviewed')
  await acceptProposal(db(), p!.id, s.reviewer, {}, { confirmCatI: true })
  expect((await item(s.items[CAT1]!.id)).status).toBe('not_a_finding')
  expect((await events(s.items[CAT1]!.id)).at(-1)!.payload).toMatchObject({ confirmCatI: true })
})

test('a viewer cannot accept or reject, and a proposal is decided only once', async () => {
  const s = await setup()
  await s.record([a(COOKIE)])
  const [p] = await proposalsFor(s.items[COOKIE]!.id)
  await expect(acceptProposal(db(), p!.id, s.viewer)).rejects.toThrow(ForbiddenError)
  await expect(rejectProposal(db(), p!.id, s.viewer)).rejects.toThrow(ForbiddenError)
  expect((await proposalsFor(s.items[COOKIE]!.id))[0]!.state).toBe('pending')
  await acceptProposal(db(), p!.id, s.reviewer)
  await expect(acceptProposal(db(), p!.id, s.reviewer)).rejects.toThrow(ConflictError)
  await expect(rejectProposal(db(), p!.id, s.reviewer)).rejects.toThrow(ConflictError)
})

test('rejecting a proposal leaves the item as it was and says who rejected it', async () => {
  const s = await setup()
  await s.record([a(COOKIE, { status: 'open' })])
  const [p] = await proposalsFor(s.items[COOKIE]!.id)
  await rejectProposal(db(), p!.id, s.reviewer, 'The cookie is set by the gateway.')
  expect(await item(s.items[COOKIE]!.id)).toMatchObject({ status: 'not_reviewed', findingDetails: '' })
  expect((await proposalsFor(s.items[COOKIE]!.id))[0]!.state).toBe('rejected')
  expect((await events(s.items[COOKIE]!.id)).at(-1)).toMatchObject({ kind: 'proposal_rejected', actor: s.userId, payload: { proposalId: p!.id, status: 'open', reason: 'The cookie is set by the gateway.' } })
})

test('bulk accept takes high-confidence proposals and skips the ones that need a person', async () => {
  const s = await setup()
  await s.record([a(CAT1), a(COOKIE, { status: 'open', confidence: 'medium' }), a(STANDARDS)], { [CAT1]: agreed })
  const out = await bulkAccept(db(), s.checklistId, s.reviewer)
  expect(out.accepted).toEqual([STANDARDS])
  expect(out.skipped.map((x) => [x.groupId, x.reason]).sort()).toEqual([[CAT1, 'cat_i_not_a_finding'], [COOKIE, 'not_high_confidence']])
  expect((await item(s.items[STANDARDS]!.id)).status).toBe('not_a_finding')
  expect((await item(s.items[CAT1]!.id)).status).toBe('not_reviewed')
  expect((await pendingProposals(db(), s.checklistId)).map((p) => p.groupId).sort()).toEqual([CAT1, COOKIE])
})

test('bulk accept asks before marking CAT I rules Not applicable, and lists them', async () => {
  const s = await setup()
  await s.record([a(CAT1, { status: 'not_applicable', citations: [] }), a(COOKIE)])
  const attempt = bulkAccept(db(), s.checklistId, s.reviewer)
  await expect(attempt).rejects.toThrow(ConfirmationRequiredError)
  await expect(attempt).rejects.toMatchObject({ groupIds: [CAT1] })
  expect((await item(s.items[COOKIE]!.id)).status).toBe('not_reviewed') // nothing is accepted until it is confirmed
  const out = await bulkAccept(db(), s.checklistId, s.reviewer, { confirm: true })
  expect(out.accepted.sort()).toEqual([CAT1, COOKIE])
  expect((await item(s.items[CAT1]!.id)).status).toBe('not_applicable')
})

test('bulk accept by a viewer is refused', async () => {
  const s = await setup()
  await s.record([a(COOKIE)])
  await expect(bulkAccept(db(), s.checklistId, s.viewer)).rejects.toThrow(ForbiddenError)
})

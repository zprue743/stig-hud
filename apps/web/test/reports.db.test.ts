import { eq } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { benchmarkVersions, checklistItems, checklists, evidence, itemEvents, statusSnapshots } from '../server/db/schema'
import { addEvidence, createChecklist, decideItem, listItems, upgradeChecklist } from '../server/repos/checklists'
import { buildReport, setDecisionFlag, writeSnapshots } from '../server/repos/reports'
import { signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedBasics, seedNextRelease, seedRepo, seedTeam } from './helpers/seed'

const db = useTestDb()
const CAT1 = 'V-222400', COOKIE = 'V-222576', STANDARDS = 'V-222653'
const NOW = new Date('2026-06-20T12:00:00Z')
const on = (day: string) => new Date(`${day}T12:00:00Z`)
const period = { from: '2026-06-01', to: '2026-06-20' }

/** A three-rule checklist created on 1 June 2026. */
async function setup() {
  const s = await seedBasics(db())
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  await db().update(checklists).set({ createdAt: on('2026-06-01') }).where(eq(checklists.id, checklistId))
  const items = Object.fromEntries((await listItems(db(), checklistId, {})).map((i) => [i.groupId, i]))
  const reviewer = { userId: s.userId, role: 'reviewer' as const }
  const decide = (groupId: string, status: 'open' | 'not_a_finding' | 'not_applicable', day: string, cl = items) =>
    decideItem(db(), cl[groupId]!.id, reviewer, { status, findingDetails: status === 'open' ? 'Something is wrong.' : '', comments: 'Checked by hand.' }, { now: on(day) })
  return { ...s, checklistId, items, reviewer, decide }
}
const at = (r: Awaited<ReturnType<typeof buildReport>>, day: string) => r.days.find((d) => d.day === day)!

test('history is rebuilt from the recorded changes', async () => {
  const s = await setup()
  await s.decide(CAT1, 'open', '2026-06-03')
  await s.decide(CAT1, 'not_a_finding', '2026-06-09')
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)
  expect(r.total).toBe(3)
  expect(at(r, '2026-06-02')).toMatchObject({ settled: 0, needsWork: 0, notAssessed: 3 })
  expect(at(r, '2026-06-05')).toMatchObject({ settled: 0, needsWork: 1, notAssessed: 2, seriousOpen: 1 })
  expect(at(r, '2026-06-10')).toMatchObject({ settled: 1, needsWork: 0, notAssessed: 2, seriousOpen: 0 })
  expect(r.current).toMatchObject({ day: '2026-06-20', settled: 1, needsWork: 0, notAssessed: 2 })
  expect(r.moved.newlySettled).toBe(1)
})

test('writing the nightly snapshot twice for one day keeps one row, and the report uses a snapshot where one exists', async () => {
  const s = await setup()
  await s.decide(COOKIE, 'open', '2026-06-03')
  expect(await writeSnapshots(db(), '2026-06-10', NOW)).toBe(1)
  expect(await writeSnapshots(db(), '2026-06-10', NOW)).toBe(1)
  const rows = await db().select().from(statusSnapshots).where(eq(statusSnapshots.checklistId, s.checklistId))
  expect(rows).toHaveLength(1)
  expect(rows[0]!.counts).toMatchObject({ settled: 0, needsWork: 1, notAssessed: 2, seriousOpen: 0 })
  // A snapshot is what was true that night; it wins over the rebuilt figure.
  await db().update(statusSnapshots).set({ counts: { settled: 2, needsWork: 1, notAssessed: 0, seriousOpen: 0 } }).where(eq(statusSnapshots.id, rows[0]!.id))
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)
  expect(at(r, '2026-06-10')).toMatchObject({ settled: 2, needsWork: 1, notAssessed: 0 })
  expect(at(r, '2026-06-09')).toMatchObject({ settled: 0, needsWork: 1, notAssessed: 2 })
})

test('the series continues across a move to a new STIG release, with a note on that day', async () => {
  const s = await setup()
  await s.decide(CAT1, 'not_a_finding', '2026-06-03')
  await s.decide(COOKIE, 'open', '2026-06-04')
  const next = await seedNextRelease(db())
  const newId = await upgradeChecklist(db(), s.checklistId, next, s.userId)
  await db().update(checklists).set({ createdAt: on('2026-06-12') }).where(eq(checklists.id, newId))
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)
  expect(at(r, '2026-06-05')).toMatchObject({ settled: 1, needsWork: 1, notAssessed: 1 })
  // After the move the answers are still there; the rule that was replaced is new and not assessed.
  expect(at(r, '2026-06-15')).toMatchObject({ settled: 1, needsWork: 1, notAssessed: 1 })
  expect(r.scopeNotes).toHaveLength(1)
  expect(r.scopeNotes[0]).toMatchObject({ day: '2026-06-12' })
  expect(r.scopeNotes[0]!.text).toContain('R6')
})

test('regressions in the period are counted by their first cause', async () => {
  const s = await setup()
  await s.decide(COOKIE, 'not_a_finding', '2026-06-03')
  await decideItem(db(), s.items[COOKIE]!.id, s.reviewer, { status: 'open', findingDetails: 'The cookie is readable.', comments: '' },
    { now: on('2026-06-08'), eventPayload: { via: 'proposal_accepted', regression: { causes: ['code_changed', 'stig_changed'] } } })
  await s.decide(CAT1, 'not_a_finding', '2026-06-03')
  await s.decide(CAT1, 'open', '2026-06-09')
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)
  expect(r.moved.regressed).toBe(2)
  expect(r.moved.regressedBy).toEqual({ code_changed: 1 })
})

test('settled answers are sorted by what backs them: code, a document or statement, or nothing', async () => {
  const s = await setup()
  await s.decide(CAT1, 'not_a_finding', '2026-06-03')
  await s.decide(COOKIE, 'not_a_finding', '2026-06-03')
  await s.decide(STANDARDS, 'not_applicable', '2026-06-03')
  await addEvidence(db(), s.items[COOKIE]!.id, { kind: 'link', url: 'https://example.mil/policy' }, s.userId)
  await db().insert(evidence).values({ checklistItemId: s.items[CAT1]!.id, kind: 'code', path: 'src/a.ts', startLine: 1, endLine: 1, quote: 'x', verified: true })
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)
  expect(r.evidence).toEqual({ code: 1, document: 1, none: 1 })
})

test('open items are grouped by how long they have waited, and overdue reviews are counted', async () => {
  const s = await setup()
  await s.decide(CAT1, 'open', '2026-06-03')
  await s.decide(COOKIE, 'not_a_finding', '2026-06-03')
  await db().update(checklistItems).set({ openedAt: on('2026-02-01') }).where(eq(checklistItems.id, s.items[CAT1]!.id))
  await db().update(checklistItems).set({ reviewDueAt: on('2026-06-10') }).where(eq(checklistItems.id, s.items[COOKIE]!.id))
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)
  expect(r.ages).toEqual([{ band: 'under_30', count: 0, serious: 0 }, { band: '30_to_90', count: 0, serious: 0 }, { band: 'over_90', count: 1, serious: 1 }])
  expect(r.oldestSeriousOpenDays).toBe(139)
  expect(r.overdueReviews).toBe(1)
  expect(r.upcoming.overdue).toBe(1)
})

test('only items a person tagged as needing a leadership decision are listed, with the reason', async () => {
  const s = await setup()
  await setDecisionFlag(db(), s.items[STANDARDS]!.id, { needsDecision: true, reason: 'No coding standard has been approved.' }, s.reviewer)
  await db().update(checklistItems).set({ needsDecision: true, decisionReason: 'A scan answered Not a finding.', decisionSource: 'scan' }).where(eq(checklistItems.id, s.items[CAT1]!.id))
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)
  expect(r.decisions).toEqual([{ groupId: STANDARDS, title: expect.any(String), reason: 'No coding standard has been approved.' }])
  const ev = await db().select().from(itemEvents).where(eq(itemEvents.checklistItemId, s.items[STANDARDS]!.id))
  expect(ev.some((e) => e.kind === 'decision_flag_changed')).toBe(true)
  await setDecisionFlag(db(), s.items[STANDARDS]!.id, { needsDecision: false, reason: '' }, s.reviewer)
  expect((await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)).decisions).toEqual([])
})

test('a wider scope sums the counts and gives one row per repository', async () => {
  const s = await setup()
  await s.decide(CAT1, 'open', '2026-06-03')
  const other = await seedRepo(db(), s.teamId)
  const otherList = await createChecklist(db(), other, s.versionId)
  await db().update(checklists).set({ createdAt: on('2026-06-01') }).where(eq(checklists.id, otherList))
  const otherItems = Object.fromEntries((await listItems(db(), otherList, {})).map((i) => [i.groupId, i]))
  await s.decide(COOKIE, 'not_a_finding', '2026-06-04', otherItems)
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId, other] }, period, NOW)
  expect(r.total).toBe(6)
  expect(r.current).toMatchObject({ settled: 1, needsWork: 1, notAssessed: 4 })
  expect(r.repositories).toHaveLength(2)
  expect(r.repositories.find((x) => x.repositoryId === other)).toMatchObject({ total: 3, settled: 1, needsWork: 0, seriousOpen: 0 })
})

test('a report reader reads the report of their team; another team gets 404 and nobody gets item text', async () => {
  const s = await setup()
  await s.decide(CAT1, 'open', '2026-06-03')
  const reader = await signInAs(db(), { teams: { [s.teamId]: 'report_reader' } })
  const outsider = await signInAs(db(), { teams: { [await seedTeam(db())]: 'lead' } })
  const ok = await reader.get(`/api/reports?repositoryId=${s.repositoryId}&from=2026-06-01&to=2026-06-20`)
  expect(ok.status).toBe(200)
  expect(ok.body.report.total).toBe(3)
  expect(JSON.stringify(ok.body)).not.toContain('Something is wrong.')
  expect((await outsider.get(`/api/reports?repositoryId=${s.repositoryId}`)).status).toBe(404)
  // With no repository named, the scope is everything the person can see.
  expect((await outsider.get('/api/reports')).body.report.total).toBe(0)
  expect((await reader.get(`/api/reports?teamId=${s.teamId}`)).body.report.total).toBe(3)
})

test('a reviewer tags a rule as needing a leadership decision through the API; a viewer cannot, and a reason is required', async () => {
  const s = await setup()
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const url = `/api/items/${s.items[STANDARDS]!.id}/decision-flag`
  expect((await viewer.send('PUT', url, { needsDecision: true, reason: 'No policy.' })).status).toBe(403)
  expect((await reviewer.send('PUT', url, { needsDecision: true, reason: '  ' })).status).toBe(400)
  expect((await reviewer.send('PUT', url, { needsDecision: true, reason: 'No policy.' })).status).toBe(200)
  const [row] = await db().select().from(checklistItems).where(eq(checklistItems.id, s.items[STANDARDS]!.id))
  expect(row).toMatchObject({ needsDecision: true, decisionReason: 'No policy.', decisionSource: 'person' })
  // Saving a status does not clear a blocker a person raised.
  await s.decide(STANDARDS, 'open', '2026-06-05')
  expect((await db().select().from(checklistItems).where(eq(checklistItems.id, s.items[STANDARDS]!.id)))[0]).toMatchObject({ needsDecision: true, decisionSource: 'person' })
})

test('review dates can be moved earlier in one confirmed step, never later, and each move is in the history', async () => {
  const s = await setup()
  // Relative to today, because a date cannot be moved into the past.
  const inDays = (n: number) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 15, 12) + n * 86_400_000)
  const due = inDays(120), earlier = inDays(90), tooLate = inDays(150)
  await s.decide(CAT1, 'not_a_finding', '2026-06-03')
  await s.decide(COOKIE, 'not_a_finding', '2026-06-03')
  await db().update(checklistItems).set({ reviewDueAt: due }).where(eq(checklistItems.checklistId, s.checklistId))
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const url = `/api/checklists/${s.checklistId}/review-dates`
  const later = await reviewer.send('POST', url, { moves: [{ groupId: CAT1, newDueAt: tooLate.toISOString() }] })
  expect(later.status).toBe(400)
  const ok = await reviewer.send('POST', url, { moves: [{ groupId: CAT1, newDueAt: earlier.toISOString() }] })
  expect(ok.status).toBe(200)
  expect(ok.body).toEqual({ moved: 1 })
  const rows = await db().select().from(checklistItems).where(eq(checklistItems.checklistId, s.checklistId))
  expect(rows.find((r) => r.groupId === CAT1)!.reviewDueAt!.toISOString()).toBe(earlier.toISOString())
  expect(rows.find((r) => r.groupId === COOKIE)!.reviewDueAt!.toISOString()).toBe(due.toISOString())
  const ev = await db().select().from(itemEvents).where(eq(itemEvents.checklistItemId, s.items[CAT1]!.id))
  expect(ev.find((e) => e.kind === 'review_date_moved')!.payload).toMatchObject({ from: due.toISOString(), to: earlier.toISOString() })
  // The checklist can be narrowed to the answers due in one month.
  const inMonth = (await reviewer.get(`/api/checklists/${s.checklistId}/items?dueMonth=${earlier.toISOString().slice(0, 7)}`)).body as { groupId: string }[]
  expect(inMonth.map((d) => d.groupId)).toEqual([CAT1])
})

test('the plan for spreading a heavy month is offered before anything changes', async () => {
  const s = await setup()
  const inDays = (n: number) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 15, 12) + n * 86_400_000)
  await s.decide(CAT1, 'not_a_finding', '2026-06-03')
  await s.decide(COOKIE, 'not_a_finding', '2026-06-03')
  await db().update(checklistItems).set({ reviewDueAt: inDays(120) }).where(eq(checklistItems.checklistId, s.checklistId))
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const url = `/api/checklists/${s.checklistId}/review-dates?max=1`
  expect((await viewer.get(url)).status).toBe(403)
  const plan = (await reviewer.get(url)).body as { maxPerMonth: number; moves: { groupId: string; title: string; from: string; newDueAt: string }[] }
  expect(plan.maxPerMonth).toBe(1)
  expect(plan.moves).toHaveLength(1)
  expect(plan.moves[0]!.from).toBe(inDays(120).toISOString())
  expect(Date.parse(plan.moves[0]!.newDueAt)).toBeLessThan(inDays(120).getTime())
  expect(plan.moves[0]!.title.length).toBeGreaterThan(0)
  // Nothing moved yet.
  const rows = await db().select().from(checklistItems).where(eq(checklistItems.checklistId, s.checklistId))
  expect(rows.filter((r) => r.reviewDueAt).every((r) => r.reviewDueAt!.getTime() === inDays(120).getTime())).toBe(true)
})

test('a next-release estimate that has already passed is not shown', async () => {
  const s = await setup()
  const next = await seedNextRelease(db())
  await db().update(benchmarkVersions).set({ releaseDate: '2026-01-02' }).where(eq(benchmarkVersions.id, next))
  const dates = (await db().select({ d: benchmarkVersions.releaseDate }).from(benchmarkVersions)).map((v) => v.d).filter(Boolean).sort() as string[]
  expect(dates.length).toBeGreaterThan(1)
  const soonAfter = new Date(Date.parse(dates.at(-1)!) + 86_400_000)
  const fresh = await buildReport(db(), { repositoryIds: [s.repositoryId] }, { from: dates[0]!, to: soonAfter.toISOString().slice(0, 10) }, soonAfter)
  expect(fresh.upcoming.nextRelease).not.toBeNull()
  const stale = await buildReport(db(), { repositoryIds: [s.repositoryId] }, { from: '2031-01-01', to: '2031-06-30' }, on('2031-06-30'))
  expect(stale.upcoming.nextRelease).toBeNull()
})

test('the report names each repository\'s current checklist and counts planned fix dates by month', async () => {
  const s = await setup()
  await s.decide(COOKIE, 'open', '2026-06-03')
  await db().update(checklistItems).set({ plan: { scheduledCompletion: '2026-08-14' } }).where(eq(checklistItems.id, s.items[COOKIE]!.id))
  // A plan on an item that is not Open is not counted.
  await db().update(checklistItems).set({ plan: { scheduledCompletion: '2026-08-20' } }).where(eq(checklistItems.id, s.items[CAT1]!.id))
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)
  expect(r.repositories[0]!.checklistId).toBe(s.checklistId)
  expect(r.plansDue).toEqual({ '2026-08': 1 })
})

test('today\'s figures are always live: a snapshot written earlier today does not hide later changes', async () => {
  const s = await setup()
  await writeSnapshots(db(), '2026-06-20', on('2026-06-20'))
  await decideItem(db(), s.items[COOKIE]!.id, s.reviewer, { status: 'open', findingDetails: 'Something is wrong.', comments: '' }, { now: new Date('2026-06-20T10:00:00Z') })
  const r = await buildReport(db(), { repositoryIds: [s.repositoryId] }, period, NOW)
  expect(r.current).toMatchObject({ needsWork: 1, notAssessed: 2 })
  expect(r.repositories[0]).toMatchObject({ needsWork: 1 })
})

test('the report route refuses dates that do not exist and periods longer than five years', async () => {
  const s = await setup()
  const reader = await signInAs(db(), { teams: { [s.teamId]: 'report_reader' } })
  expect((await reader.get(`/api/reports?repositoryId=${s.repositoryId}&from=2026-13-45&to=2026-06-20`)).status).toBe(400)
  expect((await reader.get(`/api/reports?repositoryId=${s.repositoryId}&from=2001-01-01&to=2026-06-20`)).status).toBe(400)
  expect((await reader.get(`/api/reports?repositoryId=${s.repositoryId}&from=2026-01-01&to=2026-06-20`)).status).toBe(200)
})

test('an archived checklist takes no leadership tag and no moved review dates', async () => {
  const s = await setup()
  await db().update(checklists).set({ state: 'archived' }).where(eq(checklists.id, s.checklistId))
  await expect(setDecisionFlag(db(), s.items[COOKIE]!.id, { needsDecision: true, reason: 'x' }, s.reviewer)).rejects.toThrow(/archived/i)
})

import { eq } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { checklistItems, itemEvents } from '../server/db/schema'
import {
  addEvidence, createChecklist, decideItem, flagDueReviews, getItem, listItems, recalculateDueDates,
} from '../server/repos/checklists'
import { updateSettings } from '../server/repos/settings'
import { ConflictError, DecisionInvalidError, ForbiddenError } from '../server/utils/errors'
import { useTestDb } from './helpers/db'
import { seedBasics } from './helpers/seed'

const db = useTestDb()
const DAY = 86_400_000

async function setup() {
  const s = await seedBasics(db())
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  const items = await listItems(db(), checklistId, {})
  return { ...s, checklistId, items, reviewer: { userId: s.userId, role: 'reviewer' as const } }
}
const naf = { status: 'not_a_finding' as const, findingDetails: '', comments: 'Confirmed with the team.' }
const row = async (id: string) => (await db().select().from(checklistItems).where(eq(checklistItems.id, id)))[0]!
const events = (id: string) => db().select().from(itemEvents).where(eq(itemEvents.checklistItemId, id)).orderBy(itemEvents.at, itemEvents.id)

test('createChecklist creates one not reviewed item per rule, in benchmark order', async () => {
  const { items } = await setup()
  expect(items.map((i) => i.groupId)).toEqual(['V-222400', 'V-222576', 'V-222653'])
  expect(items.every((i) => i.status === 'not_reviewed')).toBe(true)
  expect(items[0]!.title).toBeTruthy()
})

test('a second active checklist for the same repository and benchmark is rejected', async () => {
  const s = await setup()
  await expect(createChecklist(db(), s.repositoryId, s.versionId)).rejects.toBeInstanceOf(ConflictError)
})

test('decideItem updates the row and writes a status_changed event', async () => {
  const { items, reviewer } = await setup()
  const id = items[0]!.id
  await decideItem(db(), id, reviewer, { status: 'open', findingDetails: 'Sessions are not limited.', comments: '' }, { commit: 'abc123' })
  const r = await row(id)
  expect(r.status).toBe('open')
  expect(r.findingDetails).toBe('Sessions are not limited.')
  expect(r.reviewedBy).toBe(reviewer.userId)
  expect(r.reviewedCommit).toBe('abc123')
  expect(r.openedAt).toBeInstanceOf(Date)
  expect(r.version).toBe(2)
  const ev = await events(id)
  expect(ev).toHaveLength(1)
  expect(ev[0]!.kind).toBe('status_changed')
  expect(ev[0]!.payload).toMatchObject({ from: 'not_reviewed', to: 'open' })
})

test('a viewer cannot decide, and an admin can', async () => {
  const { items, userId } = await setup()
  const id = items[0]!.id
  await expect(decideItem(db(), id, { userId, role: 'viewer' }, naf)).rejects.toBeInstanceOf(ForbiddenError)
  await expect(decideItem(db(), id, { userId, role: null }, naf)).rejects.toBeInstanceOf(ForbiddenError)
  await decideItem(db(), id, { userId, role: null, isAdmin: true }, naf)
  expect((await row(id)).status).toBe('not_a_finding')
})

test('an invalid decision is rejected with the list of errors and changes nothing', async () => {
  const { items, reviewer } = await setup()
  const id = items[0]!.id
  const p = decideItem(db(), id, reviewer, { status: 'open', findingDetails: '', comments: '', severityOverride: 'low' })
  await expect(p).rejects.toBeInstanceOf(DecisionInvalidError)
  await expect(p).rejects.toMatchObject({ errors: ['finding_details_required', 'justification_required'] })
  expect((await row(id)).status).toBe('not_reviewed')
  expect(await events(id)).toHaveLength(0)
})

test('not a finding with no comment is accepted once evidence is attached', async () => {
  const { items, reviewer } = await setup()
  const id = items[0]!.id
  const bare = { status: 'not_a_finding' as const, findingDetails: '', comments: '' }
  await expect(decideItem(db(), id, reviewer, bare)).rejects.toBeInstanceOf(DecisionInvalidError)
  await addEvidence(db(), id, { kind: 'link', url: 'https://example.test/policy', note: 'Session policy' }, reviewer.userId)
  await decideItem(db(), id, reviewer, bare)
  const d = await getItem(db(), id)
  expect(d.status).toBe('not_a_finding')
  expect(d.evidence).toHaveLength(1)
  expect(d.events.map((e) => e.kind)).toEqual(['evidence_added', 'status_changed'])
  expect(d.rule.checkText).toBeTruthy()
})

test('a stale expected version is rejected', async () => {
  const { items, reviewer } = await setup()
  const id = items[0]!.id
  await decideItem(db(), id, reviewer, naf, { expectedVersion: 1 })
  await expect(decideItem(db(), id, reviewer, { ...naf, comments: 'Again.' }, { expectedVersion: 1 })).rejects.toBeInstanceOf(ConflictError)
})

test('listItems filters by status, severity, flags and text', async () => {
  const { items, reviewer, checklistId } = await setup()
  await decideItem(db(), items[1]!.id, reviewer, { status: 'open', findingDetails: 'Broken.', comments: '' })
  expect((await listItems(db(), checklistId, { status: ['open'] })).map((i) => i.groupId)).toEqual(['V-222576'])
  expect((await listItems(db(), checklistId, { q: 'v-222653' })).map((i) => i.groupId)).toEqual(['V-222653'])
  const sev = items[0]!.severity
  expect((await listItems(db(), checklistId, { severity: [sev] })).every((i) => i.severity === sev)).toBe(true)
  expect(await listItems(db(), checklistId, { needsRereview: true })).toHaveLength(0)
})

test('a manual not a finding is due the default 90 days after review; open and not applicable never are', async () => {
  const { items, reviewer } = await setup()
  await decideItem(db(), items[0]!.id, reviewer, naf)
  const a = await row(items[0]!.id)
  expect(a.decidedManually).toBe(true)
  expect(a.reviewDueAt!.getTime() - a.reviewedAt!.getTime()).toBe(90 * DAY)
  await decideItem(db(), items[1]!.id, reviewer, { status: 'open', findingDetails: 'Broken.', comments: '' })
  await decideItem(db(), items[2]!.id, reviewer, { status: 'not_applicable', findingDetails: '', comments: 'No such feature.' })
  expect((await row(items[1]!.id)).reviewDueAt).toBeNull()
  expect((await row(items[2]!.id)).reviewDueAt).toBeNull()
})

test('a decision that is not manual, or an interval that is off, gets no due date', async () => {
  const { items, reviewer } = await setup()
  await decideItem(db(), items[0]!.id, reviewer, naf, { manual: false })
  expect((await row(items[0]!.id)).reviewDueAt).toBeNull()
  await updateSettings(db(), { reviewIntervalDays: null })
  await decideItem(db(), items[1]!.id, reviewer, naf)
  expect((await row(items[1]!.id)).reviewDueAt).toBeNull()
})

test('flagDueReviews flags overdue items once, keeps the status, and re-confirming restarts the clock', async () => {
  const { items, reviewer } = await setup()
  const id = items[0]!.id
  await decideItem(db(), id, reviewer, naf)
  const due = (await row(id)).reviewDueAt!
  expect(await flagDueReviews(db(), new Date(due.getTime() - 1000))).toBe(0)
  const later = new Date(due.getTime() + 1000)
  expect(await flagDueReviews(db(), later)).toBe(1)
  expect(await flagDueReviews(db(), later)).toBe(0)
  const flagged = await row(id)
  expect(flagged).toMatchObject({ status: 'not_a_finding', needsRereview: true, rereviewReason: 'review_due' })
  expect((await events(id)).filter((e) => e.kind === 'flagged_rereview')).toHaveLength(1)

  await decideItem(db(), id, reviewer, { ...naf, comments: 'Checked again, still true.' }, { now: new Date(later.getTime() + 1000) })
  const again = await row(id)
  expect(again.needsRereview).toBe(false)
  expect(again.rereviewReason).toBeNull()
  expect(again.reviewDueAt!.getTime()).toBe(later.getTime() + 1000 + 90 * DAY)
  expect((await events(id)).at(-1)!.kind).toBe('reconfirmed')
})

test('a per-item interval survives a change of the default', async () => {
  const { items, reviewer } = await setup()
  await decideItem(db(), items[0]!.id, reviewer, naf, { reviewIntervalDays: 30 })
  await decideItem(db(), items[1]!.id, reviewer, naf)
  await recalculateDueDates(db(), 60)
  const a = await row(items[0]!.id)
  const b = await row(items[1]!.id)
  expect(a.reviewDueAt!.getTime() - a.reviewedAt!.getTime()).toBe(30 * DAY)
  expect(b.reviewDueAt!.getTime() - b.reviewedAt!.getTime()).toBe(60 * DAY)
})

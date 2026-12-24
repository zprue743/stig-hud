import { and, eq } from 'drizzle-orm'
import { strFromU8, unzipSync } from 'fflate'
import { expect, test } from 'vitest'
import { auditLog, checklistItems, checklists, itemEvents, teams } from '../server/db/schema'
import { createChecklist, decideItem, listItems } from '../server/repos/checklists'
import { signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedBasics, seedRepo, seedTeam } from './helpers/seed'

const db = useTestDb()
const CAT1 = 'V-222400', COOKIE = 'V-222576'
const on = (day: string) => new Date(`${day}T12:00:00Z`)

async function checklistFor(repositoryId: string, versionId: string, userId: string) {
  const checklistId = await createChecklist(db(), repositoryId, versionId)
  const items = Object.fromEntries((await listItems(db(), checklistId, {})).map((i) => [i.groupId, i]))
  const open = (groupId: string, day: string) => decideItem(db(), items[groupId]!.id, { userId, role: 'reviewer' }, { status: 'open', findingDetails: `Problem in ${groupId}.`, comments: '' }, { now: on(day) })
  return { checklistId, items, open }
}
async function setup() {
  const s = await seedBasics(db())
  return { ...s, ...(await checklistFor(s.repositoryId, s.versionId, s.userId)) }
}
const PLAN = { scheduledCompletion: '2026-09-30', milestones: [{ text: 'Set the cookie flag', due: '2026-08-15' }], mitigations: 'Internal network only', resources: '1 day', pointOfContact: 'App team lead' }

test('a reviewer saves the plan for an Open item and it is recorded; a viewer cannot and another team sees nothing', async () => {
  const s = await setup()
  await s.open(COOKIE, '2026-06-03')
  const url = `/api/items/${s.items[COOKIE]!.id}/plan`
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const outsider = await signInAs(db(), { teams: { [await seedTeam(db())]: 'lead' } })
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  expect((await viewer.send('PUT', url, PLAN)).status).toBe(403)
  expect((await outsider.send('PUT', url, PLAN)).status).toBe(404)
  expect((await reviewer.send('PUT', url, { ...PLAN, scheduledCompletion: 'soon' })).status).toBe(400)
  expect((await reviewer.send('PUT', url, PLAN)).status).toBe(200)
  const detail = (await reviewer.get(`/api/items/${s.items[COOKIE]!.id}`)).body
  expect(detail.plan).toEqual(PLAN)
  const events = await db().select().from(itemEvents).where(and(eq(itemEvents.checklistItemId, s.items[COOKIE]!.id), eq(itemEvents.kind, 'plan_changed')))
  expect(events).toHaveLength(1)
  expect(events[0]!.actor).toBe(reviewer.userId)
})

test('a plan can only be saved on an Open item, and it is kept but not shown once the item leaves Open', async () => {
  const s = await setup()
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const url = `/api/items/${s.items[COOKIE]!.id}/plan`
  expect((await reviewer.send('PUT', url, PLAN)).status).toBe(409)
  await s.open(COOKIE, '2026-06-03')
  expect((await reviewer.send('PUT', url, PLAN)).status).toBe(200)
  await decideItem(db(), s.items[COOKIE]!.id, { userId: s.userId, role: 'reviewer' }, { status: 'not_a_finding', findingDetails: '', comments: 'Fixed and checked.' })
  expect((await reviewer.get(`/api/items/${s.items[COOKIE]!.id}`)).body.plan).toBeNull()
  const [row] = await db().select().from(checklistItems).where(eq(checklistItems.id, s.items[COOKIE]!.id))
  expect((row!.plan as { mitigations: string }).mitigations).toBe('Internal network only')
})

test('the CSV has one row per Open item, CAT I first, with planned and default dates, and the download is in the audit log', async () => {
  const s = await setup()
  await s.open(COOKIE, '2026-06-03')
  await s.open(CAT1, '2026-06-10')
  await db().update(teams).set({ settings: { poamDueDays: { high: 14, medium: 60, low: 120 } } }).where(eq(teams.id, s.teamId))
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  await reviewer.send('PUT', `/api/items/${s.items[COOKIE]!.id}/plan`, PLAN)
  const reader = await signInAs(db(), { teams: { [s.teamId]: 'report_reader' } })
  const res = await reader.open(`/api/checklists/${s.checklistId}/poam?format=csv`)
  expect(res.status).toBe(200)
  expect(res.headers.get('content-disposition')).toMatch(/attachment; filename=".*poam.*\.csv"/)
  const lines = (await res.text()).trimEnd().split('\n')
  expect(lines[0]).toBe('UNCLASSIFIED')
  expect(lines.at(-1)).toBe('UNCLASSIFIED')
  const csv = lines.join('\n')
  expect(csv.indexOf(CAT1)).toBeLessThan(csv.indexOf(COOKIE))
  // CAT I opened 10 June with the team's 14-day default; the cookie rule has its planned date.
  expect(csv).toContain('2026-06-24')
  expect(csv).toContain('2026-09-30')
  expect(csv).toContain('ASD STIG V6R5 (ASTRA)')
  expect(csv).toContain('Internal network only')
  const log = await db().select().from(auditLog).where(eq(auditLog.action, 'poam.exported'))
  expect(log).toHaveLength(1)
  expect(log[0]).toMatchObject({ actor: reader.userId, teamId: s.teamId })
})

test('the workbook downloads as a spreadsheet, and a checklist with nothing Open says there is nothing to report', async () => {
  const s = await setup()
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const empty = await reviewer.get(`/api/checklists/${s.checklistId}/poam`)
  expect(empty.status).toBe(409)
  expect(JSON.stringify(empty.body)).toMatch(/nothing to report/i)
  await s.open(COOKIE, '2026-06-03')
  const res = await reviewer.open(`/api/checklists/${s.checklistId}/poam`)
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  const book = unzipSync(new Uint8Array(await res.arrayBuffer()))
  expect(strFromU8(book['xl/worksheets/sheet1.xml']!)).toContain(COOKIE)
  const outsider = await signInAs(db(), { teams: { [await seedTeam(db())]: 'lead' } })
  expect((await outsider.get(`/api/checklists/${s.checklistId}/poam`)).status).toBe(404)
})

test('a team workbook has a combined sheet and one per repository, and never a repository of another team', async () => {
  const s = await setup()
  await s.open(COOKIE, '2026-06-03')
  const secondRepo = await seedRepo(db(), s.teamId, 'acme/second')
  const second = await checklistFor(secondRepo, s.versionId, s.userId)
  await second.open(CAT1, '2026-06-05')
  const quietRepo = await seedRepo(db(), s.teamId, 'acme/quiet')
  await checklistFor(quietRepo, s.versionId, s.userId)
  const otherTeam = await seedTeam(db())
  const foreign = await checklistFor(await seedRepo(db(), otherTeam, 'other/secret-app'), s.versionId, s.userId)
  await foreign.open(CAT1, '2026-06-05')

  const reader = await signInAs(db(), { teams: { [s.teamId]: 'report_reader' } })
  const res = await reader.open(`/api/teams/${s.teamId}/poam`)
  expect(res.status).toBe(200)
  const book = unzipSync(new Uint8Array(await res.arrayBuffer()))
  const names = [...strFromU8(book['xl/workbook.xml']!).matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1])
  // Combined first, then the two repositories with Open items; the one with none has no sheet.
  expect(names).toHaveLength(3)
  expect(names[0]).toBe('All repositories')
  const combined = strFromU8(book['xl/worksheets/sheet1.xml']!)
  expect(combined).toContain(COOKIE)
  expect(combined).toContain(CAT1)
  expect(Object.values(book).map((f) => strFromU8(f)).join('')).not.toContain('secret-app')
  expect((await reader.get(`/api/teams/${otherTeam}/poam`)).status).toBe(404)
  expect((await db().select().from(auditLog).where(eq(auditLog.action, 'poam.exported')))).toHaveLength(1)
  expect((await db().select().from(checklists)).length).toBe(4)
})

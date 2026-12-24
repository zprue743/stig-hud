import { POAM_DEFAULT_DAYS, buildPoam, poamToCsv, poamWorkbook, type Marking, type PoamDefaults, type PoamPlan, type PoamRow, type PoamSheet } from '@astra/core'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { Db } from '../db/client'
import { checklistItems, checklists, itemEvents, repositories, teams } from '../db/schema'
import { publish } from '../utils/bus'
import { ConflictError, ForbiddenError, NotFoundError } from '../utils/errors'
import { assertActive, canDecide, readPlan, type Actor } from './checklists'
import { checklistDoc } from './interchange'
import type { TeamSettings } from './teams'

export interface PoamFile { fileName: string; contentType: string; body: string | Uint8Array; rows: number }
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const NOTHING = 'There are no Open findings, so there is nothing to report in a POA&M.'
const safe = (s: string) => s.replace(/[^\w.-]+/g, '-')

const defaultsOf = (settings: unknown): PoamDefaults => {
  const d = (settings as TeamSettings | null)?.poamDueDays
  return d ? { I: d.high, II: d.medium, III: d.low } : POAM_DEFAULT_DAYS
}

/** The POA&M rows of one checklist: its Open items with their plans, dated from the day each became Open. */
async function rowsFor(db: Db, checklistId: string, now: Date): Promise<{ rows: PoamRow[]; repository: string; base: string }> {
  const { head, doc, items } = await checklistDoc(db, checklistId)
  const [team] = await db.select({ settings: teams.settings }).from(checklists).innerJoin(repositories, eq(repositories.id, checklists.repositoryId))
    .innerJoin(teams, eq(teams.id, repositories.teamId)).where(eq(checklists.id, checklistId))
  const plans: Record<string, PoamPlan> = {}
  const firstOpened: Record<string, string> = {}
  for (const i of items) {
    const plan = readPlan(i.plan)
    if (plan) plans[i.groupId] = plan
    if (i.openedAt) firstOpened[i.groupId] = i.openedAt.toISOString().slice(0, 10)
  }
  const rows = buildPoam(doc, plans, { defaults: defaultsOf(team?.settings), firstOpened, source: `${head.slug.toUpperCase()} STIG V${head.version}R${head.release} (ASTRA)`, today: now.toISOString().slice(0, 10) })
  return { rows, repository: head.repository, base: `${safe(head.repository)}-poam-${now.toISOString().slice(0, 10)}` }
}

/** The POA&M for one checklist, as a workbook or CSV. Refused when nothing is Open. */
export async function checklistPoam(db: Db, checklistId: string, format: 'xlsx' | 'csv', marking: Marking, now: Date = new Date()): Promise<PoamFile> {
  const { rows, base } = await rowsFor(db, checklistId, now)
  if (rows.length === 0) throw new ConflictError(NOTHING)
  if (format === 'csv') return { fileName: `${base}.csv`, contentType: 'text/csv; charset=utf-8', body: poamToCsv(rows, marking), rows: rows.length }
  return { fileName: `${base}.xlsx`, contentType: XLSX, body: await poamWorkbook([{ name: 'POA&M', rows }], marking), rows: rows.length }
}

/** One workbook for a team: a combined sheet, then a sheet for each repository that has Open items. */
export async function teamPoam(db: Db, teamId: string, marking: Marking, now: Date = new Date()): Promise<PoamFile> {
  const [team] = await db.select({ name: teams.name }).from(teams).where(eq(teams.id, teamId))
  if (!team) throw new NotFoundError()
  const active = await db.select({ id: checklists.id }).from(checklists).innerJoin(repositories, eq(repositories.id, checklists.repositoryId))
    .where(and(eq(repositories.teamId, teamId), eq(checklists.state, 'active'))).orderBy(asc(repositories.fullPath))
  const sheets: PoamSheet[] = []
  for (const c of active) {
    const { rows, repository } = await rowsFor(db, c.id, now)
    // The repository is named in each description on the combined sheet, since the columns have no place for it.
    if (rows.length) sheets.push({ name: repository, rows })
  }
  if (sheets.length === 0) throw new ConflictError(NOTHING)
  const combined = sheets.flatMap((s) => s.rows.map((r) => ({ ...r, description: `[${s.name}] ${r.description}` })))
    .sort((a, b) => a.rawSeverity.length - b.rawSeverity.length || a.openedOn.localeCompare(b.openedOn)).map((r, i) => ({ ...r, item: i + 1 }))
  return {
    fileName: `${safe(team.name)}-poam-${now.toISOString().slice(0, 10)}.xlsx`, contentType: XLSX, rows: combined.length,
    body: await poamWorkbook([{ name: 'All repositories', rows: combined }, ...sheets], marking),
  }
}

/** Saves the plan of an Open item. Each save is one history event. */
export async function savePlan(db: Db, itemId: string, plan: PoamPlan, actor: Actor): Promise<void> {
  if (!canDecide(actor)) throw new ForbiddenError('Only a reviewer, a team lead or an admin can change the plan.')
  await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(checklistItems).where(eq(checklistItems.id, itemId)).for('update')
    if (!cur) throw new NotFoundError()
    await assertActive(tx, cur.checklistId)
    if (cur.status !== 'open') throw new ConflictError('A plan belongs to an Open finding. This item is not Open.')
    await tx.update(checklistItems).set({ plan, version: cur.version + 1, updatedAt: new Date() }).where(eq(checklistItems.id, itemId))
    await tx.insert(itemEvents).values({ checklistItemId: itemId, actor: actor.userId, kind: 'plan_changed', payload: { scheduledCompletion: plan.scheduledCompletion, milestones: plan.milestones.length } })
    const [where] = await tx.select({ teamId: repositories.teamId }).from(checklists).innerJoin(repositories, eq(repositories.id, checklists.repositoryId)).where(eq(checklists.id, cur.checklistId))
    if (where) await publish(tx, { type: 'item.changed', checklistId: cur.checklistId, groupId: cur.groupId, version: cur.version + 1, teamId: where.teamId })
  })
}

/** How many planned completion dates fall in each month, for the upcoming-work panel of the report. */
export async function plannedByMonth(db: Db, checklistIds: string[]): Promise<Record<string, number>> {
  if (checklistIds.length === 0) return {}
  const rows = await db.select({ plan: checklistItems.plan }).from(checklistItems).where(and(inArray(checklistItems.checklistId, checklistIds), eq(checklistItems.status, 'open')))
  const out: Record<string, number> = {}
  for (const r of rows) {
    const day = readPlan(r.plan)?.scheduledCompletion
    if (day) out[day.slice(0, 7)] = (out[day.slice(0, 7)] ?? 0) + 1
  }
  return out
}

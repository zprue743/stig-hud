import {
  bucketSeries, estimateNextRelease, forecast, rebuildDailyCounts, spreadReviews, upcomingReviews,
  type DayCounts, type RegressionCause, type Report, type Severity, type Status,
} from '@astra/core'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { benchmarkVersions, checklistItems, checklists, evidence, itemEvents, repositories, rules, statusSnapshots, teams } from '../db/schema'
import { publish } from '../utils/bus'
import { BadRequestError, ForbiddenError, NotFoundError } from '../utils/errors'
import { assertActive, canDecide, type Actor } from './checklists'
import { plannedByMonth } from './poam'

const DAY_MS = 86_400_000
const dayOf = (d: Date | string | number) => new Date(d).toISOString().slice(0, 10)
const SETTLED = new Set<string>(['not_a_finding', 'not_applicable'])
const STATUS_EVENTS = ['status_changed', 'imported']

export interface RepositoryRow { repositoryId: string; checklistId: string | null; fullPath: string; teamId: string; teamName: string; total: number; settled: number; needsWork: number; notAssessed: number; seriousOpen: number; trend: 'better' | 'worse' | 'same' | 'new' }
export type BuiltReport = Report & {
  period: { from: string; to: string }
  /** Every day of the period, for the table view and for charts that want more than the bucketed points. */
  days: DayCounts[]
  /** One row per repository in scope. */
  repositories: RepositoryRow[]
  /** Planned completion dates of Open items, counted by month (`YYYY-MM`). */
  plansDue: Record<string, number>
  /** The largest number needing work on any day of the period, and how settled things were when it began. */
  peakNeedsWork: number
  startSettled: number
}

interface Link { id: string; repositoryId: string; versionId: string; upgradedFromId: string | null; state: string; createdAt: Date; version: number; release: number }
interface ItemRow { id: string; groupId: string; status: string; severity: Severity; title: string; needsDecision: boolean; decisionReason: string; decisionSource: string | null; reviewDueAt: Date | null; reviewedAt: Date | null; openedAt: Date | null }

async function chainsFor(db: Db, repositoryIds: string[]): Promise<Link[][]> {
  if (repositoryIds.length === 0) return []
  const all = await db.select({
    id: checklists.id, repositoryId: checklists.repositoryId, versionId: checklists.benchmarkVersionId, upgradedFromId: checklists.upgradedFromId,
    state: checklists.state, createdAt: checklists.createdAt, version: benchmarkVersions.version, release: benchmarkVersions.release,
  }).from(checklists).innerJoin(benchmarkVersions, eq(benchmarkVersions.id, checklists.benchmarkVersionId)).where(inArray(checklists.repositoryId, repositoryIds))
  const byId = new Map(all.map((c) => [c.id, c]))
  return all.filter((c) => c.state === 'active').map((active) => {
    const chain: Link[] = [active]
    // Oldest first. The guard stops a loop if the links were ever wrong.
    for (let c = active; c.upgradedFromId && byId.has(c.upgradedFromId) && chain.length < 100;) { c = byId.get(c.upgradedFromId)!; chain.unshift(c) }
    return chain
  })
}

const effectiveSeverity = sql<Severity>`coalesce(${checklistItems.severityOverride}, ${rules.severity})`
async function itemsOf(db: Db, checklistIds: string[]): Promise<Map<string, ItemRow[]>> {
  const out = new Map<string, ItemRow[]>(checklistIds.map((id) => [id, []]))
  if (checklistIds.length === 0) return out
  const rows = await db.select({
    checklistId: checklistItems.checklistId, id: checklistItems.id, groupId: checklistItems.groupId, status: checklistItems.status, severity: effectiveSeverity, title: rules.title,
    needsDecision: checklistItems.needsDecision, decisionReason: checklistItems.decisionReason, decisionSource: checklistItems.decisionSource,
    reviewDueAt: checklistItems.reviewDueAt, reviewedAt: checklistItems.reviewedAt, openedAt: checklistItems.openedAt,
  }).from(checklistItems).innerJoin(checklists, eq(checklists.id, checklistItems.checklistId))
    .innerJoin(rules, and(eq(rules.benchmarkVersionId, checklists.benchmarkVersionId), eq(rules.groupId, checklistItems.groupId)))
    .where(inArray(checklistItems.checklistId, checklistIds)).orderBy(asc(checklistItems.groupId))
  for (const { checklistId, ...r } of rows) out.get(checklistId)!.push(r)
  return out
}

interface StatusEvent { itemId: string; at: Date; from: string; to: string; regression?: { causes?: RegressionCause[] } }
async function statusEvents(db: Db, checklistIds: string[]): Promise<StatusEvent[]> {
  if (checklistIds.length === 0) return []
  const rows = await db.select({ itemId: itemEvents.checklistItemId, at: itemEvents.at, payload: itemEvents.payload }).from(itemEvents)
    .innerJoin(checklistItems, eq(checklistItems.id, itemEvents.checklistItemId))
    .where(and(inArray(checklistItems.checklistId, checklistIds), inArray(itemEvents.kind, STATUS_EVENTS))).orderBy(asc(itemEvents.at), asc(itemEvents.id))
  return rows.map((r) => {
    const p = r.payload as { from?: string; to?: string; regression?: { causes?: RegressionCause[] } }
    return { itemId: r.itemId, at: r.at, from: p.from ?? 'not_reviewed', to: p.to ?? 'not_reviewed', regression: p.regression }
  }).filter((e) => e.from !== e.to)
}

const countsOf = (items: { status: string; severity: Severity }[], day: string): DayCounts => {
  const c: DayCounts = { day, settled: 0, needsWork: 0, notAssessed: 0, seriousOpen: 0 }
  for (const i of items) {
    if (i.status === 'open') { c.needsWork++; if (i.severity === 'high') c.seriousOpen++ } else if (i.status === 'not_reviewed') c.notAssessed++
    else c.settled++
  }
  return c
}
const add = (a: DayCounts, b: DayCounts): DayCounts => ({ day: a.day, settled: a.settled + b.settled, needsWork: a.needsWork + b.needsWork, notAssessed: a.notAssessed + b.notAssessed, seriousOpen: a.seriousOpen + b.seriousOpen })
const empty = (day: string): DayCounts => ({ day, settled: 0, needsWork: 0, notAssessed: 0, seriousOpen: 0 })

/**
 * The counts of one checklist for each day it was the current one. A checklist that began with
 * answers already in place (carried over from an earlier release) has no event for them, so its
 * starting state is worked out backwards: what each item was before its first recorded change.
 */
function daysOfLink(link: Link, until: number, items: ItemRow[], events: StatusEvent[], from: string, to: string): DayCounts[] {
  const start = Math.max(Date.parse(`${from}T00:00:00Z`), Date.parse(`${dayOf(link.createdAt)}T00:00:00Z`))
  const end = Math.min(Date.parse(`${to}T00:00:00Z`), until - DAY_MS)
  if (end < start) return []
  const groupOf = new Map(items.map((i) => [i.id, i.groupId]))
  const first = new Map<string, StatusEvent>()
  for (const e of events) if (groupOf.has(e.itemId) && !first.has(e.itemId)) first.set(e.itemId, e)
  const replay = events.filter((e) => groupOf.has(e.itemId)).map((e) => ({ groupId: groupOf.get(e.itemId)!, at: e.at.toISOString(), to: e.to as Status }))
  const began = new Date(Math.min(link.createdAt.getTime(), ...replay.map((e) => Date.parse(e.at)))).toISOString()
  for (const i of items) {
    const initial = first.get(i.id)?.from ?? i.status
    if (initial !== 'not_reviewed') replay.push({ groupId: i.groupId, at: began, to: initial as Status })
  }
  // The starting state goes first when it shares a timestamp with a real change.
  replay.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return rebuildDailyCounts(items.map((i) => ({ groupId: i.groupId, severity: i.severity })), replay, dayOf(start), dayOf(end))
}

/** Writes tonight's snapshot for every active checklist. Running it again for the same day replaces that day's row. */
export async function writeSnapshots(db: Db, day: string, now: Date = new Date()): Promise<number> {
  const active = await db.select({ id: checklists.id }).from(checklists).where(eq(checklists.state, 'active'))
  const items = await itemsOf(db, active.map((c) => c.id))
  for (const c of active) {
    const list = items.get(c.id) ?? []
    const { day: _d, ...counts } = countsOf(list, day)
    const overdue = list.filter((i) => i.status === 'not_a_finding' && i.reviewDueAt && i.reviewDueAt.getTime() < now.getTime()).length
    const row = { checklistId: c.id, day, counts, overdueReviews: overdue }
    await db.insert(statusSnapshots).values(row).onConflictDoUpdate({ target: [statusSnapshots.checklistId, statusSnapshots.day], set: { counts, overdueReviews: overdue, updatedAt: now } })
  }
  return active.length
}

/**
 * The leadership report for some repositories over a period (spec 8B). Everything in it is counted
 * from the checklist and its history; nothing is written by a model.
 */
export async function buildReport(db: Db, scope: { repositoryIds: string[] }, period: { from: string; to: string }, now: Date = new Date()): Promise<BuiltReport> {
  const chains = await chainsFor(db, scope.repositoryIds)
  const links = chains.flat()
  const [items, events, snaps, repos] = await Promise.all([
    itemsOf(db, links.map((l) => l.id)),
    statusEvents(db, links.map((l) => l.id)),
    links.length ? db.select().from(statusSnapshots).where(inArray(statusSnapshots.checklistId, links.map((l) => l.id))) : Promise.resolve([]),
    scope.repositoryIds.length
      ? db.select({ id: repositories.id, fullPath: repositories.fullPath, teamId: repositories.teamId, teamName: teams.name }).from(repositories).innerJoin(teams, eq(teams.id, repositories.teamId)).where(inArray(repositories.id, scope.repositoryIds)).orderBy(asc(teams.name), asc(repositories.fullPath))
      : Promise.resolve([]),
  ])
  const today = dayOf(now)
  const to = period.to > today ? today : period.to
  // The forecast needs month ends before the period when the period is short.
  const historyFrom = dayOf(Math.min(Date.parse(period.from), Date.parse(to) - 125 * DAY_MS))
  const snapshot = new Map(snaps.map((s) => [`${s.checklistId} ${s.day}`, s.counts as Omit<DayCounts, 'day'>]))

  const allDays: string[] = []
  for (let t = Date.parse(`${historyFrom}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) allDays.push(dayOf(t))
  const total = new Map(allDays.map((d) => [d, empty(d)]))
  const perRepo = new Map<string, Map<string, DayCounts>>()
  const scopeNotes: Report['scopeNotes'] = []
  for (const chain of chains) {
    const mine = perRepo.get(chain[0]!.repositoryId) ?? new Map<string, DayCounts>()
    perRepo.set(chain[0]!.repositoryId, mine)
    chain.forEach((link, n) => {
      const next = chain[n + 1]
      const until = next ? Date.parse(`${dayOf(next.createdAt)}T00:00:00Z`) : Date.parse(`${to}T00:00:00Z`) + DAY_MS
      for (const d of daysOfLink(link, until, items.get(link.id) ?? [], events, historyFrom, to)) {
        // Today is always counted live: a snapshot written earlier in the day would hide what happened since.
        const s = d.day === today ? undefined : snapshot.get(`${link.id} ${d.day}`)
        const counts = s ? { day: d.day, ...s } : d
        total.set(d.day, add(total.get(d.day)!, counts))
        mine.set(d.day, add(mine.get(d.day) ?? empty(d.day), counts))
      }
      if (n > 0) {
        const day = dayOf(link.createdAt)
        const before = (items.get(chain[n - 1]!.id) ?? []).length, after = (items.get(link.id) ?? []).length
        if (day >= period.from && day <= to) scopeNotes.push({ day, text: `The checklist moved to STIG release V${link.version}R${link.release}: ${after} requirements, ${before === after ? 'the same number as before' : `was ${before}`}.` })
      }
    })
  }
  const days = allDays.filter((d) => d >= period.from).map((d) => total.get(d)!)
  const current = total.get(to) ?? empty(to)

  const activeIds = new Set(chains.map((c) => c.at(-1)!.id))
  const activeItems = [...items.entries()].filter(([id]) => activeIds.has(id)).flatMap(([, list]) => list)
  const linkIds = new Set(links.map((l) => l.id))
  const itemLink = new Map([...items.entries()].flatMap(([id, list]) => list.map((i) => [i.id, id] as [string, string])))
  const inPeriod = events.filter((e) => linkIds.has(itemLink.get(e.itemId) ?? '') && dayOf(e.at) >= period.from && dayOf(e.at) <= to)
  const regressed = inPeriod.filter((e) => e.from === 'not_a_finding' && e.to === 'open')
  const regressedBy: Partial<Record<RegressionCause, number>> = {}
  for (const e of regressed) {
    const cause = e.regression?.causes?.[0]
    if (cause) regressedBy[cause] = (regressedBy[cause] ?? 0) + 1
  }

  const open = activeItems.filter((i) => i.status === 'open')
  const ageDays = (i: ItemRow) => Math.floor((now.getTime() - (i.openedAt ?? now).getTime()) / DAY_MS)
  const band = (name: Report['ages'][number]['band'], test: (d: number) => boolean) => {
    const list = open.filter((i) => test(ageDays(i)))
    return { band: name, count: list.length, serious: list.filter((i) => i.severity === 'high').length }
  }
  const seriousAges = open.filter((i) => i.severity === 'high').map(ageDays)

  const settled = activeItems.filter((i) => SETTLED.has(i.status))
  const backing = settled.length ? await db.select({ itemId: evidence.checklistItemId, kind: evidence.kind }).from(evidence).where(inArray(evidence.checklistItemId, settled.map((i) => i.id))) : []
  const withCode = new Set(backing.filter((b) => b.kind === 'code').map((b) => b.itemId))
  const withAny = new Set(backing.map((b) => b.itemId))

  const overdue = activeItems.filter((i) => i.status === 'not_a_finding' && i.reviewDueAt && i.reviewDueAt.getTime() < now.getTime()).length
  const months = upcomingReviews(activeItems.filter((i) => i.status === 'not_a_finding').map((i) => ({ groupId: i.groupId, reviewDueAt: i.reviewDueAt?.toISOString() ?? null, reviewedAt: i.reviewedAt?.toISOString() ?? null })), now.toISOString())
  const heaviest = months.reduce<(typeof months)[number] | null>((best, m) => (m.due > (best?.due ?? 0) ? m : best), null)

  const monthly = bucketSeries(allDays.map((d) => total.get(d)!), { from: historyFrom, to: dayOf(Math.max(Date.parse(to), Date.parse(historyFrom) + 400 * DAY_MS)) }).filter((d) => d.day <= to)
  // Only whole months of real history count toward a forecast: days before the first checklist have nothing in them.
  const firstDay = links.length ? dayOf(Math.min(...links.map((l) => l.createdAt.getTime()))) : to
  const history = monthly.filter((m) => m.day >= firstDay)

  const versions = chains.length ? await db.select({ benchmarkId: benchmarkVersions.benchmarkId, releaseDate: benchmarkVersions.releaseDate }).from(benchmarkVersions)
    .where(inArray(benchmarkVersions.benchmarkId, db.select({ id: benchmarkVersions.benchmarkId }).from(benchmarkVersions).where(inArray(benchmarkVersions.id, chains.map((c) => c.at(-1)!.versionId))))) : []

  // An estimate that has already passed says nothing useful: the library is behind, or DISA is late.
  const nextRelease = estimateNextRelease(versions.map((v) => v.releaseDate).filter((d): d is string => !!d), [])

  const rows: RepositoryRow[] = repos.map((r) => {
    const mine = perRepo.get(r.id)
    const nowC = mine?.get(to) ?? empty(to)
    const then = mine?.get(period.from)
    const count = nowC.settled + nowC.needsWork + nowC.notAssessed
    const trend = !then || then.settled + then.needsWork + then.notAssessed === 0 ? 'new' : nowC.settled > then.settled ? 'better' : nowC.settled < then.settled ? 'worse' : 'same'
    return { repositoryId: r.id, checklistId: chains.find((c) => c[0]!.repositoryId === r.id)?.at(-1)?.id ?? null, fullPath: r.fullPath, teamId: r.teamId, teamName: r.teamName, total: count, settled: nowC.settled, needsWork: nowC.needsWork, notAssessed: nowC.notAssessed, seriousOpen: nowC.seriousOpen, trend }
  })

  return {
    asOf: now.toISOString(), period: { from: period.from, to }, total: current.settled + current.needsWork + current.notAssessed, current,
    series: bucketSeries(days, { from: period.from, to }), days,
    moved: { newlySettled: inPeriod.filter((e) => SETTLED.has(e.to) && !SETTLED.has(e.from)).length, fixesMerged: 0, regressed: regressed.length, regressedBy },
    ages: [band('under_30', (d) => d < 30), band('30_to_90', (d) => d >= 30 && d <= 90), band('over_90', (d) => d > 90)],
    evidence: { code: settled.filter((i) => withCode.has(i.id)).length, document: settled.filter((i) => !withCode.has(i.id) && withAny.has(i.id)).length, none: settled.filter((i) => !withAny.has(i.id)).length },
    overdueReviews: overdue, oldestSeriousOpenDays: seriousAges.length ? Math.max(...seriousAges) : null,
    decisions: activeItems.filter((i) => i.needsDecision && i.decisionSource === 'person' && !SETTLED.has(i.status)).map((i) => ({ groupId: i.groupId, title: i.title, reason: i.decisionReason })),
    scopeNotes, forecast: forecast(history),
    upcoming: {
      overdue, months, heaviest: heaviest?.month ?? null, reviewDaysEstimate: null,
      nextRelease: nextRelease && nextRelease.around >= today ? nextRelease : null,
    },
    repositories: rows, plansDue: await plannedByMonth(db, [...activeIds]), peakNeedsWork: Math.max(0, ...days.map((d) => d.needsWork)), startSettled: days[0]?.settled ?? 0,
  }
}

/** A reviewer tags an item as blocked on a decision from leadership, with a one-line reason, or clears the tag. */
export async function setDecisionFlag(db: Db, itemId: string, input: { needsDecision: boolean; reason: string }, actor: Actor): Promise<void> {
  if (!canDecide(actor)) throw new ForbiddenError('Only a reviewer, a team lead or an admin can change this.')
  await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(checklistItems).where(eq(checklistItems.id, itemId)).for('update')
    if (!cur) throw new NotFoundError()
    await assertActive(tx, cur.checklistId)
    const reason = input.needsDecision ? input.reason.trim() : ''
    await tx.update(checklistItems).set({ needsDecision: input.needsDecision, decisionReason: reason, decisionSource: input.needsDecision ? 'person' : null, version: cur.version + 1, updatedAt: new Date() }).where(eq(checklistItems.id, itemId))
    await tx.insert(itemEvents).values({ checklistItemId: itemId, actor: actor.userId, kind: 'decision_flag_changed', payload: { needsDecision: input.needsDecision, reason } })
    const [where] = await tx.select({ teamId: repositories.teamId }).from(checklists).innerJoin(repositories, eq(repositories.id, checklists.repositoryId)).where(eq(checklists.id, cur.checklistId))
    if (where) await publish(tx, { type: 'item.changed', checklistId: cur.checklistId, groupId: cur.groupId, version: cur.version + 1, teamId: where.teamId })
  })
}

/**
 * Gives some answers an earlier re-review date. All of the moves are applied or none: a move to a
 * later date, to the past, or for an answer with no review date is refused.
 */
export async function moveReviewDates(db: Db, checklistId: string, moves: { groupId: string; newDueAt: string }[], actor: Actor, now: Date = new Date()): Promise<number> {
  if (!canDecide(actor)) throw new ForbiddenError('Only a reviewer, a team lead or an admin can change review dates.')
  return db.transaction(async (tx) => {
    await assertActive(tx, checklistId)
    const rows = await tx.select().from(checklistItems).where(and(eq(checklistItems.checklistId, checklistId), inArray(checklistItems.groupId, moves.map((m) => m.groupId)))).for('update')
    const byGroup = new Map(rows.map((r) => [r.groupId, r]))
    for (const m of moves) {
      const item = byGroup.get(m.groupId)
      const to = new Date(m.newDueAt)
      if (!item?.reviewDueAt || item.status !== 'not_a_finding') throw new BadRequestError(`${m.groupId} has no review date to move.`)
      if (to.getTime() >= item.reviewDueAt.getTime()) throw new BadRequestError(`${m.groupId}: a review date can only be moved earlier.`)
      if (to.getTime() < now.getTime() - DAY_MS) throw new BadRequestError(`${m.groupId}: a review date cannot be moved into the past.`)
    }
    for (const m of moves) {
      const item = byGroup.get(m.groupId)!
      await tx.update(checklistItems).set({ reviewDueAt: new Date(m.newDueAt), version: item.version + 1, updatedAt: now }).where(eq(checklistItems.id, item.id))
      await tx.insert(itemEvents).values({ checklistItemId: item.id, actor: actor.userId, kind: 'review_date_moved', payload: { from: item.reviewDueAt!.toISOString(), to: new Date(m.newDueAt).toISOString() } })
    }
    const [where] = await tx.select({ repositoryId: checklists.repositoryId, teamId: repositories.teamId }).from(checklists).innerJoin(repositories, eq(repositories.id, checklists.repositoryId)).where(eq(checklists.id, checklistId))
    if (where) await publish(tx, { type: 'checklist.changed', checklistId, repositoryId: where.repositoryId, teamId: where.teamId })
    return moves.length
  })
}

/** What "Spread these out" would do: which answers get an earlier review date so no month holds more than `maxPerMonth`. Changes nothing. */
export async function planReviewSpread(db: Db, checklistId: string, maxPerMonth: number | null, now: Date = new Date()): Promise<{ maxPerMonth: number; moves: { groupId: string; title: string; from: string; newDueAt: string }[] }> {
  const list = ((await itemsOf(db, [checklistId])).get(checklistId) ?? []).filter((i) => i.status === 'not_a_finding' && i.reviewDueAt && i.reviewDueAt.getTime() >= now.getTime())
  // With no figure given, aim for an even load over the months that have any.
  const months = new Set(list.map((i) => i.reviewDueAt!.toISOString().slice(0, 7)))
  const monthsAhead = Math.max(1, ...[...months].map((m) => (Number(m.slice(0, 4)) - now.getUTCFullYear()) * 12 + Number(m.slice(5, 7)) - now.getUTCMonth()))
  const max = maxPerMonth ?? Math.max(1, Math.ceil(list.length / monthsAhead))
  const byGroup = new Map(list.map((i) => [i.groupId, i]))
  const moves = spreadReviews(list.map((i) => ({ groupId: i.groupId, reviewDueAt: i.reviewDueAt!.toISOString() })), now.toISOString(), max)
  return { maxPerMonth: max, moves: moves.map((m) => ({ ...m, title: byGroup.get(m.groupId)!.title, from: byGroup.get(m.groupId)!.reviewDueAt!.toISOString() })) }
}

import { and, asc, count, desc, eq, inArray, lt, sql } from 'drizzle-orm'
import { reviewDueAt, validateDecision, type Decision, type Role, type Severity, type Status } from '@astra/core'
import type { Db } from '../db/client'
import {
  benchmarkVersions, checklistItems, checklists, evidence, itemEvents, repositories, rules, settings, teams, users,
} from '../db/schema'
import { ConflictError, DecisionInvalidError, ForbiddenError, NotFoundError } from '../utils/errors'

export interface Actor { userId: string; role: Role | null; isAdmin?: boolean }
export const canDecide = (a: Actor) => a.isAdmin === true || a.role === 'reviewer' || a.role === 'lead'

export interface ItemFilter {
  status?: Status[]
  severity?: Severity[]
  q?: string
  needsRereview?: boolean
  needsDecision?: boolean
}
export interface ItemRow {
  id: string
  groupId: string
  stigId: string
  title: string
  /** The severity in force: the override when there is one, else the benchmark's. */
  severity: Severity
  benchmarkSeverity: Severity
  status: Status
  needsRereview: boolean
  rereviewReason: string | null
  needsDecision: boolean
  reviewDueAt: Date | null
  reviewedAt: Date | null
  evidenceCount: number
  version: number
}
export interface EvidenceRow {
  id: string
  kind: string
  path: string | null
  startLine: number | null
  endLine: number | null
  commitSha: string | null
  quote: string | null
  verified: boolean
  url: string | null
  note: string | null
  fileName: string | null
  createdAt: Date
}
export interface EventRow { id: string; actor: string; actorName: string | null; kind: string; payload: unknown; at: Date }
export interface ItemDetail extends ItemRow {
  checklistId: string
  repositoryId: string
  teamId: string
  findingDetails: string
  comments: string
  severityOverride: Severity | null
  overrideJustification: string
  decisionReason: string
  decidedManually: boolean
  reviewIntervalDays: number | null
  reviewedBy: string | null
  reviewedByName: string | null
  reviewedCommit: string | null
  openedAt: Date | null
  rule: { ruleId: string; discussion: string; checkText: string; fixText: string; ccis: string[] }
  evidence: EvidenceRow[]
  events: EventRow[]
}
export type NewEvidence =
  | { kind: 'link'; url: string; note?: string }
  | { kind: 'note'; note: string }
  | { kind: 'file'; fileName: string; fileBytes: Buffer; note?: string }
  | { kind: 'code'; path: string; startLine: number; endLine: number; commitSha: string; quote: string; verified: boolean; note?: string }

/** Creates a checklist with one Not reviewed item per rule. One active checklist per repository and benchmark. */
export async function createChecklist(db: Db, repositoryId: string, versionId: string, target: Record<string, unknown> = {}): Promise<string> {
  return db.transaction(async (tx) => {
    const [version] = await tx.select({ benchmarkId: benchmarkVersions.benchmarkId }).from(benchmarkVersions).where(eq(benchmarkVersions.id, versionId))
    if (!version) throw new NotFoundError('That STIG release was not found.')
    // Serialize creation per repository so two requests cannot both pass the check below.
    await tx.execute(sql`select 1 from ${repositories} where ${repositories.id} = ${repositoryId} for update`)
    const active = await tx
      .select({ id: checklists.id })
      .from(checklists)
      .innerJoin(benchmarkVersions, eq(benchmarkVersions.id, checklists.benchmarkVersionId))
      .where(and(eq(checklists.repositoryId, repositoryId), eq(checklists.state, 'active'), eq(benchmarkVersions.benchmarkId, version.benchmarkId)))
    if (active.length) throw new ConflictError('This repository already has an active checklist for that benchmark.')

    const [c] = await tx.insert(checklists).values({ repositoryId, benchmarkVersionId: versionId, target }).returning({ id: checklists.id })
    const groupIds = await tx.select({ groupId: rules.groupId }).from(rules).where(eq(rules.benchmarkVersionId, versionId)).orderBy(asc(rules.ordinal))
    const rows = groupIds.map((r) => ({ checklistId: c!.id, groupId: r.groupId }))
    for (let i = 0; i < rows.length; i += 500) await tx.insert(checklistItems).values(rows.slice(i, i + 500))
    return c!.id
  })
}

const evidenceCount = sql<number>`(select count(*)::int from ${evidence} where ${evidence.checklistItemId} = ${checklistItems.id})`
const effectiveSeverity = sql<Severity>`coalesce(${checklistItems.severityOverride}, ${rules.severity})`

const itemColumns = {
  id: checklistItems.id,
  groupId: checklistItems.groupId,
  stigId: rules.stigId,
  title: rules.title,
  severity: effectiveSeverity,
  benchmarkSeverity: rules.severity,
  status: checklistItems.status,
  needsRereview: checklistItems.needsRereview,
  rereviewReason: checklistItems.rereviewReason,
  needsDecision: checklistItems.needsDecision,
  reviewDueAt: checklistItems.reviewDueAt,
  reviewedAt: checklistItems.reviewedAt,
  evidenceCount,
  version: checklistItems.version,
}
const joinRule = and(eq(rules.benchmarkVersionId, checklists.benchmarkVersionId), eq(rules.groupId, checklistItems.groupId))

export async function listItems(db: Db, checklistId: string, filter: ItemFilter): Promise<ItemRow[]> {
  const where = [eq(checklistItems.checklistId, checklistId)]
  if (filter.status?.length) where.push(inArray(checklistItems.status, filter.status))
  if (filter.severity?.length) where.push(inArray(effectiveSeverity, filter.severity))
  if (filter.needsRereview !== undefined) where.push(eq(checklistItems.needsRereview, filter.needsRereview))
  if (filter.needsDecision !== undefined) where.push(eq(checklistItems.needsDecision, filter.needsDecision))
  const q = filter.q?.trim()
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`
    where.push(sql`(${checklistItems.groupId} ilike ${like} or ${rules.stigId} ilike ${like} or ${rules.title} ilike ${like})`)
  }
  const rows = await db
    .select(itemColumns)
    .from(checklistItems)
    .innerJoin(checklists, eq(checklists.id, checklistItems.checklistId))
    .innerJoin(rules, joinRule)
    .where(and(...where))
    .orderBy(asc(rules.ordinal))
  return rows as ItemRow[]
}

export async function getItem(db: Db, itemId: string): Promise<ItemDetail> {
  const [row] = await db
    .select({
      ...itemColumns,
      checklistId: checklistItems.checklistId,
      repositoryId: checklists.repositoryId,
      teamId: repositories.teamId,
      findingDetails: checklistItems.findingDetails,
      comments: checklistItems.comments,
      severityOverride: checklistItems.severityOverride,
      overrideJustification: checklistItems.overrideJustification,
      decisionReason: checklistItems.decisionReason,
      decidedManually: checklistItems.decidedManually,
      reviewIntervalDays: checklistItems.reviewIntervalDays,
      reviewedBy: checklistItems.reviewedBy,
      reviewedByName: users.name,
      reviewedCommit: checklistItems.reviewedCommit,
      openedAt: checklistItems.openedAt,
      ruleId: rules.ruleId,
      discussion: rules.discussion,
      checkText: rules.checkText,
      fixText: rules.fixText,
      ccis: rules.ccis,
    })
    .from(checklistItems)
    .innerJoin(checklists, eq(checklists.id, checklistItems.checklistId))
    .innerJoin(repositories, eq(repositories.id, checklists.repositoryId))
    .innerJoin(rules, joinRule)
    .leftJoin(users, eq(users.id, checklistItems.reviewedBy))
    .where(eq(checklistItems.id, itemId))
  if (!row) throw new NotFoundError('That checklist item was not found.')
  const ev = await db
    .select({
      id: evidence.id, kind: evidence.kind, path: evidence.path, startLine: evidence.startLine, endLine: evidence.endLine,
      commitSha: evidence.commitSha, quote: evidence.quote, verified: evidence.verified, url: evidence.url, note: evidence.note,
      fileName: evidence.fileName, createdAt: evidence.createdAt,
    })
    .from(evidence)
    .where(eq(evidence.checklistItemId, itemId))
    .orderBy(asc(evidence.createdAt), asc(evidence.id))
  const events = await db
    .select({ id: itemEvents.id, actor: itemEvents.actor, actorName: users.name, kind: itemEvents.kind, payload: itemEvents.payload, at: itemEvents.at })
    .from(itemEvents)
    .leftJoin(users, sql`${users.id}::text = ${itemEvents.actor}`)
    .where(eq(itemEvents.checklistItemId, itemId))
    .orderBy(asc(itemEvents.at), asc(itemEvents.id))
  const { ruleId, discussion, checkText, fixText, ccis, ...rest } = row
  return { ...(rest as Omit<ItemDetail, 'rule' | 'evidence' | 'events'>), rule: { ruleId, discussion, checkText, fixText, ccis }, evidence: ev, events }
}

/** The re-review interval in force for a repository's team: the team's own setting when it has one, else the installation's. */
export async function defaultReviewInterval(db: Db, itemId: string): Promise<number | null> {
  const [row] = await db
    .select({ teamSettings: teams.settings })
    .from(checklistItems)
    .innerJoin(checklists, eq(checklists.id, checklistItems.checklistId))
    .innerJoin(repositories, eq(repositories.id, checklists.repositoryId))
    .innerJoin(teams, eq(teams.id, repositories.teamId))
    .where(eq(checklistItems.id, itemId))
  const team = (row?.teamSettings ?? {}) as { reviewIntervalDays?: number | null }
  if ('reviewIntervalDays' in team) return team.reviewIntervalDays ?? null
  await db.insert(settings).values({ singleton: true }).onConflictDoNothing()
  const [s] = await db.select({ days: settings.reviewIntervalDays }).from(settings)
  return s?.days ?? null
}

export interface DecideOptions {
  commit?: string
  /** False when the decision comes from accepting a scan proposal backed by verified citations. Default true. */
  manual?: boolean
  /** Overrides the default interval for this item. Leave out to use the default. */
  reviewIntervalDays?: number | null
  /** The item version the person was looking at. A mismatch means someone else changed it first. */
  expectedVersion?: number
  /** Extra fields for the event, such as the proposal that was accepted. */
  eventPayload?: Record<string, unknown>
  now?: Date
}

/** Sets an item's status and text on behalf of a person. Writes one event. */
export async function decideItem(db: Db, itemId: string, actor: Actor, d: Omit<Decision, 'evidenceCount'>, opts: DecideOptions = {}): Promise<void> {
  if (!canDecide(actor)) throw new ForbiddenError('Only a reviewer, a team lead or an admin can change a status.')
  const fallbackInterval = await defaultReviewInterval(db, itemId)
  await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(checklistItems).where(eq(checklistItems.id, itemId)).for('update')
    if (!cur) throw new NotFoundError('That checklist item was not found.')
    if (opts.expectedVersion !== undefined && opts.expectedVersion !== cur.version) {
      throw new ConflictError('Someone else changed this item while you were editing. Reload to see their change.')
    }
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(evidence).where(eq(evidence.checklistItemId, itemId))
    const errors = validateDecision({ ...d, evidenceCount: n })
    if (errors.length) throw new DecisionInvalidError(errors)

    const now = opts.now ?? new Date()
    const manual = opts.manual ?? true
    const timed = manual && d.status === 'not_a_finding'
    const perItem = opts.reviewIntervalDays !== undefined ? opts.reviewIntervalDays : timed ? cur.reviewIntervalDays : null
    const interval = perItem ?? fallbackInterval
    const from = cur.status as Status
    const override = d.severityOverride ?? null
    await tx.update(checklistItems).set({
      status: d.status,
      findingDetails: d.findingDetails,
      comments: d.comments,
      severityOverride: override,
      overrideJustification: override ? (d.overrideJustification ?? '') : '',
      needsRereview: false,
      rereviewReason: null,
      reviewedBy: d.status === 'not_reviewed' ? null : actor.userId,
      reviewedAt: d.status === 'not_reviewed' ? null : now,
      reviewedCommit: opts.commit ?? null,
      decidedManually: manual,
      reviewIntervalDays: timed ? (opts.reviewIntervalDays !== undefined ? opts.reviewIntervalDays : cur.reviewIntervalDays) : null,
      reviewDueAt: timed ? reviewDueAt(now, interval) : null,
      openedAt: d.status === 'open' ? (from === 'open' ? cur.openedAt : now) : null,
      version: cur.version + 1,
    }).where(eq(checklistItems.id, itemId))

    const changed = from !== d.status
    const payload: Record<string, unknown> = { ...opts.eventPayload, from, to: d.status, manual }
    if (opts.commit) payload.commit = opts.commit
    if ((cur.severityOverride ?? null) !== override) payload.severityOverride = { from: cur.severityOverride ?? null, to: override }
    if (!changed) {
      if (cur.findingDetails !== d.findingDetails) payload.findingDetailsChanged = true
      if (cur.comments !== d.comments) payload.commentsChanged = true
    }
    await tx.insert(itemEvents).values({ checklistItemId: itemId, actor: actor.userId, kind: changed ? 'status_changed' : 'reconfirmed', payload, at: now })
  })
}

export async function addEvidence(db: Db, itemId: string, e: NewEvidence, actorId: string): Promise<string> {
  return db.transaction(async (tx) => {
    const [item] = await tx.select({ id: checklistItems.id }).from(checklistItems).where(eq(checklistItems.id, itemId))
    if (!item) throw new NotFoundError('That checklist item was not found.')
    const [row] = await tx.insert(evidence).values({ checklistItemId: itemId, addedBy: actorId, ...e }).returning({ id: evidence.id })
    const { kind } = e
    const label = e.kind === 'link' ? e.url : e.kind === 'file' ? e.fileName : e.kind === 'code' ? `${e.path}:${e.startLine}` : e.note.slice(0, 80)
    await tx.insert(itemEvents).values({ checklistItemId: itemId, actor: actorId, kind: 'evidence_added', payload: { evidenceId: row!.id, kind, label } })
    return row!.id
  })
}

/** Flags manual Not a finding answers that are past their review date. Never changes a status. Safe to run again. */
export async function flagDueReviews(db: Db, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .update(checklistItems)
      .set({ needsRereview: true, rereviewReason: 'review_due' })
      .where(and(eq(checklistItems.status, 'not_a_finding'), lt(checklistItems.reviewDueAt, now), eq(checklistItems.needsRereview, false)))
      .returning({ id: checklistItems.id, dueAt: checklistItems.reviewDueAt })
    if (due.length) {
      await tx.insert(itemEvents).values(due.map((i) => ({
        checklistItemId: i.id, actor: 'system', kind: 'flagged_rereview', payload: { reason: 'review_due', dueAt: i.dueAt?.toISOString() }, at: now,
      })))
    }
    return due.length
  })
}

/** After the default interval changes: recompute due dates of items that use the default, from when each was last reviewed. */
export async function recalculateDueDates(db: Db, days: number | null, teamId?: string): Promise<number> {
  const scope = teamId
    ? sql`and ${checklistItems.checklistId} in (select c.id from ${checklists} c join ${repositories} r on r.id = c.repository_id where r.team_id = ${teamId})`
    : sql`and ${checklistItems.checklistId} not in (select c.id from ${checklists} c join ${repositories} r on r.id = c.repository_id join ${teams} t on t.id = r.team_id where t.settings ? 'reviewIntervalDays')`
  const due = days === null ? sql`null` : sql`${checklistItems.reviewedAt} + make_interval(days => ${days})`
  const r = await db.execute(sql`
    update ${checklistItems} set review_due_at = ${due}
    where ${checklistItems.status} = 'not_a_finding' and ${checklistItems.decidedManually} = true
      and ${checklistItems.reviewIntervalDays} is null and ${checklistItems.reviewedAt} is not null ${scope}`)
  return r.rowCount ?? 0
}

export async function getChecklist(db: Db, checklistId: string) {
  const [row] = await db
    .select({
      id: checklists.id, repositoryId: checklists.repositoryId, teamId: repositories.teamId, state: checklists.state,
      benchmarkVersionId: checklists.benchmarkVersionId, target: checklists.target, upgradedFromId: checklists.upgradedFromId, createdAt: checklists.createdAt,
    })
    .from(checklists)
    .innerJoin(repositories, eq(repositories.id, checklists.repositoryId))
    .where(eq(checklists.id, checklistId))
  return row ?? null
}

export async function listChecklists(db: Db, repositoryId: string) {
  return db
    .select({
      id: checklists.id, state: checklists.state, benchmarkVersionId: checklists.benchmarkVersionId, createdAt: checklists.createdAt,
      version: benchmarkVersions.version, release: benchmarkVersions.release, ruleCount: benchmarkVersions.ruleCount,
    })
    .from(checklists)
    .innerJoin(benchmarkVersions, eq(benchmarkVersions.id, checklists.benchmarkVersionId))
    .where(eq(checklists.repositoryId, repositoryId))
    .orderBy(desc(checklists.createdAt))
}

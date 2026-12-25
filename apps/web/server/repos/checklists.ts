import { and, asc, count, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import { DUE_SOON_DAYS, diffBenchmarks, planUpgrade, reviewDueAt, summarize, validateDecision, type Decision, type ItemState, type PoamPlan, type Role, type Severity, type Status } from '@astra/core'
import type { Db } from '../db/client'
import {
  benchmarkVersions, benchmarks, checklistItems, checklists, evidence, itemEvents, repositories, rules, settings, teams, users,
} from '../db/schema'
import { getRules } from './catalog'
import { ConflictError, DecisionInvalidError, ForbiddenError, NotFoundError } from '../utils/errors'
import { publish } from '../utils/bus'

export interface Actor { userId: string; role: Role | null; isAdmin?: boolean }
export const canDecide = (a: Actor) => a.isAdmin === true || a.role === 'reviewer' || a.role === 'lead'

export interface ItemFilter {
  status?: Status[]
  severity?: Severity[]
  q?: string
  needsRereview?: boolean
  needsDecision?: boolean
  /** Timed re-review: past its date, or within the due-soon window. */
  review?: 'overdue' | 'due_soon'
  now?: Date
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
/** The stored plan as a complete object, or null when nothing has been entered. */
export function readPlan(stored: unknown): PoamPlan | null {
  const p = (stored ?? {}) as Partial<PoamPlan>
  if (!p.scheduledCompletion && !p.milestones?.length && !p.mitigations && !p.resources && !p.pointOfContact) return null
  return { scheduledCompletion: p.scheduledCompletion ?? null, milestones: p.milestones ?? [], mitigations: p.mitigations ?? '', resources: p.resources ?? '', pointOfContact: p.pointOfContact ?? '' }
}

export interface ItemDetail extends ItemRow {
  checklistId: string
  repositoryId: string
  teamId: string
  findingDetails: string
  comments: string
  severityOverride: Severity | null
  overrideJustification: string
  decisionReason: string
  decisionSource: string | null
  decidedManually: boolean
  reviewIntervalDays: number | null
  reviewedBy: string | null
  reviewedByName: string | null
  reviewedCommit: string | null
  openedAt: Date | null
  plan: PoamPlan | null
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
    await announceChecklist(tx, c!.id)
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
  if (filter.review) {
    const now = filter.now ?? new Date()
    const soon = new Date(now.getTime() + DUE_SOON_DAYS * 86_400_000)
    where.push(eq(checklistItems.status, 'not_a_finding'))
    if (filter.review === 'overdue') where.push(lt(checklistItems.reviewDueAt, now))
    else where.push(gte(checklistItems.reviewDueAt, now), lt(checklistItems.reviewDueAt, soon))
  }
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
      decisionSource: checklistItems.decisionSource,
      storedPlan: checklistItems.plan,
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
  const { ruleId, discussion, checkText, fixText, ccis, storedPlan, ...rest } = row
  // The plan belongs to an Open finding. It is kept when the item leaves Open, and shown again if it reopens.
  const plan = row.status === 'open' ? readPlan(storedPlan) : null
  return { ...(rest as Omit<ItemDetail, 'rule' | 'evidence' | 'events' | 'plan'>), plan, rule: { ruleId, discussion, checkText, fixText, ccis }, evidence: ev, events }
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

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

async function ownerOf(tx: Tx | Db, checklistId: string) {
  const [o] = await tx
    .select({ teamId: repositories.teamId, repositoryId: checklists.repositoryId })
    .from(checklists)
    .innerJoin(repositories, eq(repositories.id, checklists.repositoryId))
    .where(eq(checklists.id, checklistId))
  return o!
}
/** Live event for one changed item. Published in the writing transaction, so it is sent only if the change commits. */
export async function announceItem(tx: Tx, checklistId: string, groupId: string, version: number): Promise<void> {
  const { teamId } = await ownerOf(tx, checklistId)
  await publish(tx, { type: 'item.changed', teamId, checklistId, groupId, version })
}
/** Live event for a checklist that was created, replaced or changed in bulk. */
export async function announceChecklist(tx: Tx, checklistId: string): Promise<void> {
  const { teamId, repositoryId } = await ownerOf(tx, checklistId)
  await publish(tx, { type: 'checklist.changed', teamId, checklistId, repositoryId })
}

/** An archived checklist is a record of what was true before an upgrade. It does not change. */
export async function assertActive(tx: Tx | Db, checklistId: string): Promise<void> {
  const [c] = await tx.select({ state: checklists.state }).from(checklists).where(eq(checklists.id, checklistId))
  if (c?.state !== 'active') throw new ConflictError('This checklist is archived and can no longer be changed.')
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
    await assertActive(tx, cur.checklistId)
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
      // A person has now decided, whatever a scan had flagged. A blocker raised for leadership stays until it is cleared by hand.
      needsDecision: cur.decisionSource === 'person' ? cur.needsDecision : false,
      decisionReason: cur.decisionSource === 'person' ? cur.decisionReason : '',
      decisionSource: cur.decisionSource === 'person' ? 'person' : null,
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
    await announceItem(tx, cur.checklistId, cur.groupId, cur.version + 1)
  })
}

export async function addEvidence(db: Db, itemId: string, e: NewEvidence, actorId: string): Promise<string> {
  return db.transaction(async (tx) => {
    const [item] = await tx.select({ id: checklistItems.id, checklistId: checklistItems.checklistId, groupId: checklistItems.groupId, version: checklistItems.version }).from(checklistItems).where(eq(checklistItems.id, itemId))
    if (!item) throw new NotFoundError('That checklist item was not found.')
    await assertActive(tx, item.checklistId)
    const [row] = await tx.insert(evidence).values({ checklistItemId: itemId, addedBy: actorId, ...e }).returning({ id: evidence.id })
    const { kind } = e
    const label = e.kind === 'link' ? e.url : e.kind === 'file' ? e.fileName : e.kind === 'code' ? `${e.path}:${e.startLine}` : e.note.slice(0, 80)
    await tx.insert(itemEvents).values({ checklistItemId: itemId, actor: actorId, kind: 'evidence_added', payload: { evidenceId: row!.id, kind, label } })
    await announceItem(tx, item.checklistId, item.groupId, item.version)
    return row!.id
  })
}

/**
 * Removes evidence a person attached: a link, a note or a file. Code a scan cited stays, because it is the
 * record of what an accepted answer rested on. A file is also removed from the archived checklists it was
 * carried from, so that what should not be stored is gone. The history keeps a line without the content.
 */
export async function removeEvidence(db: Db, evidenceId: string, actorId: string): Promise<{ kind: string; label: string }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({
      kind: evidence.kind, fileName: evidence.fileName, hash: sql<string | null>`md5(${evidence.fileBytes})`, item: checklistItems, repositoryId: checklists.repositoryId,
    }).from(evidence).innerJoin(checklistItems, eq(checklistItems.id, evidence.checklistItemId)).innerJoin(checklists, eq(checklists.id, checklistItems.checklistId)).where(eq(evidence.id, evidenceId))
    if (!row) throw new NotFoundError('That evidence was not found.')
    await assertActive(tx, row.item.checklistId)
    if (row.kind === 'code') throw new ConflictError('Code a scan cited is part of the record and cannot be removed.')
    // Two people removing the last two pieces at once must not leave the answer with nothing behind it.
    await tx.select({ id: checklistItems.id }).from(checklistItems).where(eq(checklistItems.id, row.item.id)).for('update')
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(evidence).where(eq(evidence.checklistItemId, row.item.id))
    if (n <= 1 && row.item.status === 'not_a_finding' && !row.item.comments.trim()) throw new ConflictError('This is the only thing behind the Not a finding answer. Add a comment or other evidence first.')
    await tx.delete(evidence).where(eq(evidence.id, evidenceId))
    if (row.kind === 'file' && row.hash) {
      const kin = tx.select({ id: checklistItems.id }).from(checklistItems).innerJoin(checklists, eq(checklists.id, checklistItems.checklistId))
        .where(and(eq(checklists.repositoryId, row.repositoryId), eq(checklistItems.groupId, row.item.groupId)))
      await tx.delete(evidence).where(and(eq(evidence.kind, 'file'), inArray(evidence.checklistItemId, kin), sql`md5(${evidence.fileBytes}) = ${row.hash}`))
    }
    const label = row.kind === 'file' ? row.fileName ?? 'a file' : row.kind === 'link' ? 'a link' : 'a note'
    await tx.insert(itemEvents).values({ checklistItemId: row.item.id, actor: actorId, kind: 'evidence_removed', payload: { evidenceId, kind: row.kind, label } })
    await announceItem(tx, row.item.checklistId, row.item.groupId, row.item.version)
    return { kind: row.kind, label }
  })
}

/** Flags manual Not a finding answers that are past their review date. Never changes a status. Safe to run again. */
export async function flagDueReviews(db: Db, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    const due = await tx
      .update(checklistItems)
      .set({ needsRereview: true, rereviewReason: 'review_due' })
      .where(and(eq(checklistItems.status, 'not_a_finding'), lt(checklistItems.reviewDueAt, now), eq(checklistItems.needsRereview, false)))
      .returning({ id: checklistItems.id, dueAt: checklistItems.reviewDueAt, checklistId: checklistItems.checklistId })
    for (const checklistId of new Set(due.map((d) => d.checklistId))) await announceChecklist(tx, checklistId)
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

/** What the overview shows: the counts, the reviews coming due, one strip cell per rule and a newer release when there is one. */
export async function checklistSummary(db: Db, checklistId: string, now = new Date()) {
  const [c] = await db
    .select({
      id: checklists.id, state: checklists.state, repositoryId: checklists.repositoryId, target: checklists.target, createdAt: checklists.createdAt,
      upgradedFromId: checklists.upgradedFromId, benchmarkVersionId: checklists.benchmarkVersionId, benchmarkId: benchmarkVersions.benchmarkId,
      version: benchmarkVersions.version, release: benchmarkVersions.release, benchmarkTitle: benchmarks.title, benchmarkSlug: benchmarks.slug,
    })
    .from(checklists)
    .innerJoin(benchmarkVersions, eq(benchmarkVersions.id, checklists.benchmarkVersionId))
    .innerJoin(benchmarks, eq(benchmarks.id, benchmarkVersions.benchmarkId))
    .where(eq(checklists.id, checklistId))
  if (!c) throw new NotFoundError('That checklist was not found.')
  const items = await listItems(db, checklistId, {})
  const soon = now.getTime() + DUE_SOON_DAYS * 86_400_000
  const timed = items.filter((i) => i.status === 'not_a_finding' && i.reviewDueAt)
  const [newer] = await db
    .select({ versionId: benchmarkVersions.id, version: benchmarkVersions.version, release: benchmarkVersions.release })
    .from(benchmarkVersions)
    .where(and(eq(benchmarkVersions.benchmarkId, c.benchmarkId), sql`(${benchmarkVersions.version}, ${benchmarkVersions.release}) > (${c.version}, ${c.release})`))
    .orderBy(desc(benchmarkVersions.version), desc(benchmarkVersions.release))
    .limit(1)
  const { benchmarkId: _b, ...checklist } = c
  return {
    checklist,
    counts: summarize(items),
    total: items.length,
    reviews: {
      overdue: timed.filter((i) => i.reviewDueAt!.getTime() < now.getTime()).length,
      dueSoon: timed.filter((i) => i.reviewDueAt!.getTime() >= now.getTime() && i.reviewDueAt!.getTime() < soon).length,
      flagged: items.filter((i) => i.needsRereview).length,
    },
    strip: items.map((i) => ({ id: i.id, groupId: i.groupId, status: i.status, severity: i.severity, title: i.title, needsRereview: i.needsRereview })),
    upgrade: c.state === 'active' ? (newer ?? null) : null,
  }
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

/**
 * Moves a checklist to another version of its benchmark (spec section 6.3). The old checklist is
 * archived as it stood; the new one carries every answer, with changed rules flagged for re-review.
 */
export async function upgradeChecklist(db: Db, checklistId: string, toVersionId: string, actorId: string): Promise<string> {
  return db.transaction(async (tx) => {
    const [old] = await tx.select().from(checklists).where(eq(checklists.id, checklistId)).for('update')
    if (!old) throw new NotFoundError('That checklist was not found.')
    if (old.state !== 'active') throw new ConflictError('This checklist is archived and can no longer be changed.')
    if (old.benchmarkVersionId === toVersionId) throw new ConflictError('The checklist is already on that release.')
    const versions = await tx
      .select({ id: benchmarkVersions.id, benchmarkId: benchmarkVersions.benchmarkId, version: benchmarkVersions.version, release: benchmarkVersions.release })
      .from(benchmarkVersions)
      .where(inArray(benchmarkVersions.id, [old.benchmarkVersionId, toVersionId]))
    const from = versions.find((v) => v.id === old.benchmarkVersionId)!
    const to = versions.find((v) => v.id === toVersionId)
    if (!to) throw new NotFoundError('That STIG release was not found.')
    if (to.benchmarkId !== from.benchmarkId) throw new ConflictError('A checklist can only move to another release of the same benchmark.')

    const diff = diffBenchmarks(await getRules(tx as unknown as Db, from.id), await getRules(tx as unknown as Db, to.id))
    const oldItems = await tx.select().from(checklistItems).where(eq(checklistItems.checklistId, checklistId))
    const byGroup = new Map(oldItems.map((i) => [i.groupId, i]))
    const plan = planUpgrade(oldItems.map((i): ItemState => ({
      groupId: i.groupId, status: i.status as Status, findingDetails: i.findingDetails, comments: i.comments,
      severityOverride: i.severityOverride as Severity | null, overrideJustification: i.overrideJustification, needsRereview: i.needsRereview,
    })), diff)
    const flagged = new Set(plan.flagged)
    const fields = new Map(diff.changed.map((c) => [c.to.groupId, c.fields]))

    await tx.update(checklists).set({ state: 'archived' }).where(eq(checklists.id, checklistId))
    const [fresh] = await tx
      .insert(checklists)
      .values({ repositoryId: old.repositoryId, benchmarkVersionId: toVersionId, target: old.target, upgradedFromId: checklistId })
      .returning({ id: checklists.id })

    const rows = plan.items.map((it) => {
      const prev = plan.source[it.groupId] ? byGroup.get(plan.source[it.groupId]!) : undefined
      return {
        checklistId: fresh!.id,
        groupId: it.groupId,
        status: it.status,
        findingDetails: it.findingDetails,
        comments: it.comments,
        severityOverride: it.severityOverride,
        overrideJustification: it.overrideJustification,
        needsRereview: it.needsRereview,
        rereviewReason: flagged.has(it.groupId) ? 'rule_changed' : (prev?.rereviewReason ?? null),
        needsDecision: prev?.needsDecision ?? false,
        decisionReason: prev?.decisionReason ?? '',
        decisionSource: prev?.decisionSource ?? null,
        reviewedBy: prev?.reviewedBy ?? null,
        reviewedAt: prev?.reviewedAt ?? null,
        reviewedCommit: prev?.reviewedCommit ?? null,
        reviewedVersionId: prev && prev.status !== 'not_reviewed' ? (prev.reviewedVersionId ?? from.id) : null,
        decidedManually: prev?.decidedManually ?? false,
        reviewIntervalDays: prev?.reviewIntervalDays ?? null,
        reviewDueAt: prev?.reviewDueAt ?? null,
        openedAt: prev?.openedAt ?? null,
        plan: prev?.plan ?? {},
      }
    })
    const created: { id: string; groupId: string }[] = []
    for (let i = 0; i < rows.length; i += 200) {
      created.push(...await tx.insert(checklistItems).values(rows.slice(i, i + 200)).returning({ id: checklistItems.id, groupId: checklistItems.groupId }))
    }
    const newId = new Map(created.map((c) => [c.groupId, c.id]))

    // Evidence is copied, so the archived checklist keeps its own.
    const oldToNew = new Map<string, string>()
    for (const [toGroup, fromGroup] of Object.entries(plan.source)) {
      const o = byGroup.get(fromGroup)
      if (o) oldToNew.set(o.id, newId.get(toGroup)!)
    }
    if (oldToNew.size) {
      const ev = await tx.select().from(evidence).where(inArray(evidence.checklistItemId, [...oldToNew.keys()]))
      const copies = ev.map(({ id: _id, createdAt, updatedAt: _u, proposalId: _p, checklistItemId, ...rest }) => ({ ...rest, createdAt, checklistItemId: oldToNew.get(checklistItemId!)! }))
      for (let i = 0; i < copies.length; i += 200) await tx.insert(evidence).values(copies.slice(i, i + 200))
    }

    const added = new Set(plan.added)
    const base = { fromChecklistId: checklistId, from: `V${from.version}R${from.release}`, to: `V${to.version}R${to.release}` }
    const events = created.map((c) => ({
      checklistItemId: c.id,
      actor: actorId,
      kind: 'upgraded',
      payload: added.has(c.groupId)
        ? { ...base, change: 'added' }
        : fields.has(c.groupId)
          ? { ...base, change: 'changed', fields: fields.get(c.groupId), fromGroupId: plan.source[c.groupId] }
          : { ...base, change: 'unchanged', fromGroupId: plan.source[c.groupId] },
    }))
    for (let i = 0; i < events.length; i += 500) await tx.insert(itemEvents).values(events.slice(i, i + 500))
    await announceChecklist(tx, fresh!.id)
    return fresh!.id
  })
}

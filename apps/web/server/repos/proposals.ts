import { isCatI, type Confidence, type Severity, type Status } from '@astra/core'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { webLinks } from '../codehost/links'
import { CHANGE_REQUEST_NAME, type CodeHostKind } from '../codehost/types'
import type { Db } from '../db/client'
import type { StoredRegression } from './scans'
import { checklistItems, checklists, codeHosts, evidence, itemEvents, proposals, repositories, rules, scans } from '../db/schema'
import { publish } from '../utils/bus'
import { ConfirmationRequiredError, ConflictError, DecisionInvalidError, ForbiddenError, NotFoundError } from '../utils/errors'
import { canDecide, decideItem, type Actor } from './checklists'

export { ConfirmationRequiredError }

export interface PendingProposal {
  id: string
  scanId: string
  itemId: string
  groupId: string
  status: Status
  confidence: Confidence
  rationale: string
  draftFindingDetails: string
  flags: { catI?: boolean; needsCloserLook?: boolean }
  /** Set when the proposal turns a Not a finding answer into Open: what changed since that answer (spec 8.1). */
  regression: StoredRegression | null
  /** The rule's severity in the benchmark, and the team's override if there is one. */
  severity: Severity
  severityOverride: Severity | null
  currentStatus: Status
  createdAt: Date
}
export type SkipReason = 'cat_i_not_a_finding' | 'not_high_confidence' | 'invalid'

const selection = {
  id: proposals.id, scanId: proposals.scanId, itemId: proposals.checklistItemId, groupId: checklistItems.groupId, status: proposals.status,
  confidence: proposals.confidence, rationale: proposals.rationale, draftFindingDetails: proposals.draftFindingDetails, flags: proposals.flags, regression: proposals.regression,
  severity: rules.severity, severityOverride: checklistItems.severityOverride, currentStatus: checklistItems.status, createdAt: proposals.createdAt,
}
const joined = (db: Pick<Db, 'select'>) => db.select(selection).from(proposals)
  .innerJoin(checklistItems, eq(proposals.checklistItemId, checklistItems.id))
  .innerJoin(checklists, eq(checklistItems.checklistId, checklists.id))
  .innerJoin(rules, and(eq(rules.benchmarkVersionId, checklists.benchmarkVersionId), eq(rules.groupId, checklistItems.groupId)))

/** The proposals of a checklist that wait for a person, oldest rule first. */
export async function pendingProposals(db: Db, checklistId: string): Promise<PendingProposal[]> {
  return (await joined(db).where(and(eq(checklistItems.checklistId, checklistId), eq(proposals.state, 'pending'))).orderBy(checklistItems.groupId)) as PendingProposal[]
}

export interface ProposalEvidence { path: string; startLine: number; endLine: number; commitSha: string | null; quote: string }
export type ProposalWithEvidence = PendingProposal & { evidence: ProposalEvidence[] }

async function withEvidence(db: Db, list: PendingProposal[]): Promise<ProposalWithEvidence[]> {
  if (list.length === 0) return []
  const rows = await db.select({ proposalId: evidence.proposalId, path: evidence.path, startLine: evidence.startLine, endLine: evidence.endLine, commitSha: evidence.commitSha, quote: evidence.quote })
    .from(evidence).where(inArray(evidence.proposalId, list.map((p) => p.id))).orderBy(asc(evidence.createdAt), asc(evidence.id))
  return list.map((p) => ({ ...p, evidence: rows.filter((r) => r.proposalId === p.id).map((r) => ({ path: r.path ?? '', startLine: r.startLine ?? 1, endLine: r.endLine ?? 1, commitSha: r.commitSha, quote: r.quote ?? '' })) }))
}

/** A checklist's pending proposals with the code each one cites. */
export async function pendingWithEvidence(db: Db, checklistId: string): Promise<ProposalWithEvidence[]> {
  return withEvidence(db, await pendingProposals(db, checklistId))
}

/** The proposal waiting on one item, if there is one. */
export async function pendingForItem(db: Db, itemId: string): Promise<ProposalWithEvidence | null> {
  const rows = (await joined(db).where(and(eq(proposals.checklistItemId, itemId), eq(proposals.state, 'pending')))) as PendingProposal[]
  return (await withEvidence(db, rows))[0] ?? null
}

/** The team a proposal belongs to, through its item. */
export async function proposalItem(db: Db, proposalId: string): Promise<string | null> {
  const [p] = await db.select({ itemId: proposals.checklistItemId }).from(proposals).where(eq(proposals.id, proposalId))
  return p?.itemId ?? null
}

const guarded = (p: PendingProposal) => p.status === 'not_a_finding' && isCatI({ severity: p.severity }, { severityOverride: p.severityOverride })

async function announce(db: Pick<Db, 'execute' | 'select'>, itemId: string): Promise<void> {
  const [row] = await db.select({ checklistId: checklistItems.checklistId, groupId: checklistItems.groupId, teamId: repositories.teamId }).from(checklistItems)
    .innerJoin(checklists, eq(checklistItems.checklistId, checklists.id)).innerJoin(repositories, eq(checklists.repositoryId, repositories.id)).where(eq(checklistItems.id, itemId))
  if (row) await publish(db, { type: 'proposal.changed', checklistId: row.checklistId, groupId: row.groupId, teamId: row.teamId })
}

/**
 * Accepts a scan's proposal on behalf of a reviewer: the item takes the proposed status, the draft
 * finding details (or the reviewer's edit) and the verified citations, and remembers the commit.
 * Not a finding on a CAT I rule needs `confirmCatI`, which is written into the item's history.
 */
export async function acceptProposal(db: Db, proposalId: string, actor: Actor, edits: { findingDetails?: string; comments?: string } = {}, opts: { confirmCatI?: boolean } = {}): Promise<void> {
  if (!canDecide(actor)) throw new ForbiddenError('Only a reviewer, a team lead or an admin can accept a proposal.')
  await db.transaction(async (tx) => {
    const [locked] = await tx.select({ state: proposals.state }).from(proposals).where(eq(proposals.id, proposalId)).for('update')
    if (!locked) throw new NotFoundError('That proposal was not found.')
    if (locked.state !== 'pending') throw new ConflictError('This proposal has already been decided or replaced by a newer scan.')
    const [p] = (await joined(tx).where(eq(proposals.id, proposalId))) as PendingProposal[]
    if (!p) throw new NotFoundError('That proposal was not found.')
    if (guarded(p) && !opts.confirmCatI) throw new ConfirmationRequiredError('Accepting Not a finding for a CAT I rule needs your explicit confirmation.', [p.groupId])

    const [item] = await tx.select().from(checklistItems).where(eq(checklistItems.id, p.itemId))
    const [scan] = await tx.select({ commitSha: scans.commitSha }).from(scans).where(eq(scans.id, p.scanId))
    const cited = await tx.select().from(evidence).where(eq(evidence.proposalId, proposalId))
    if (cited.length) {
      await tx.insert(evidence).values(cited.map((c) => ({ checklistItemId: p.itemId, kind: c.kind, path: c.path, startLine: c.startLine, endLine: c.endLine, commitSha: c.commitSha, quote: c.quote, verified: c.verified, addedBy: actor.userId })))
    }
    // The checklist's own rules still apply: Not applicable needs a reason, and Not a finding needs evidence or a comment.
    const needsWords = p.status === 'not_applicable' || (p.status === 'not_a_finding' && cited.length === 0)
    const comments = edits.comments ?? (item!.comments || (needsWords ? p.rationale : ''))
    await decideItem(tx as unknown as Db, p.itemId, actor, {
      status: p.status, findingDetails: edits.findingDetails ?? p.draftFindingDetails, comments,
      severityOverride: item!.severityOverride as Severity | null, overrideJustification: item!.overrideJustification,
    }, {
      commit: scan?.commitSha ?? undefined, manual: false,
      eventPayload: { via: 'proposal_accepted', proposalId, scanId: p.scanId, confidence: p.confidence, ...(guarded(p) ? { confirmCatI: true } : {}), ...(p.regression ? { regression: p.regression } : {}), ...(edits.findingDetails !== undefined && edits.findingDetails !== p.draftFindingDetails ? { edited: true } : {}) },
    })
    await tx.update(proposals).set({ state: 'accepted', updatedAt: new Date() }).where(eq(proposals.id, proposalId))
    await announce(tx, p.itemId)
  })
}

/** Turns a proposal down. The item stays as it was; the rejection is kept in its history. */
export async function rejectProposal(db: Db, proposalId: string, actor: Actor, reason = ''): Promise<void> {
  if (!canDecide(actor)) throw new ForbiddenError('Only a reviewer, a team lead or an admin can reject a proposal.')
  await db.transaction(async (tx) => {
    const [p] = await tx.select().from(proposals).where(eq(proposals.id, proposalId)).for('update')
    if (!p) throw new NotFoundError('That proposal was not found.')
    if (p.state !== 'pending') throw new ConflictError('This proposal has already been decided or replaced by a newer scan.')
    await tx.update(proposals).set({ state: 'rejected', updatedAt: new Date() }).where(eq(proposals.id, proposalId))
    await tx.insert(itemEvents).values({ checklistItemId: p.checklistItemId, actor: actor.userId, kind: 'proposal_rejected', payload: { proposalId, scanId: p.scanId, status: p.status, confidence: p.confidence, reason: reason.trim() } })
    await announce(tx, p.checklistItemId)
  })
}

/**
 * Accepts every pending proposal of a checklist that is safe to take without reading it closely:
 * high confidence only. Not a finding on a CAT I rule is never included, and neither is an Open
 * the scan was unsure of. Marking CAT I rules Not applicable needs `confirm`, and until it is given
 * nothing is accepted.
 */
export async function bulkAccept(db: Db, checklistId: string, actor: Actor, opts: { confirm?: boolean } = {}): Promise<{ accepted: string[]; skipped: { proposalId: string; groupId: string; reason: SkipReason }[] }> {
  if (!canDecide(actor)) throw new ForbiddenError('Only a reviewer, a team lead or an admin can accept proposals.')
  const pending = await pendingProposals(db, checklistId)
  const skipped: { proposalId: string; groupId: string; reason: SkipReason }[] = []
  const take: PendingProposal[] = []
  for (const p of pending) {
    if (guarded(p)) skipped.push({ proposalId: p.id, groupId: p.groupId, reason: 'cat_i_not_a_finding' })
    else if (p.confidence !== 'high' || p.flags.needsCloserLook) skipped.push({ proposalId: p.id, groupId: p.groupId, reason: 'not_high_confidence' })
    else take.push(p)
  }
  const catINotApplicable = take.filter((p) => p.status === 'not_applicable' && isCatI({ severity: p.severity }, { severityOverride: p.severityOverride })).map((p) => p.groupId)
  if (catINotApplicable.length && !opts.confirm) {
    throw new ConfirmationRequiredError(`This would mark ${catINotApplicable.length} CAT I ${catINotApplicable.length === 1 ? 'rule' : 'rules'} Not applicable: ${catINotApplicable.join(', ')}. Confirm to continue.`, catINotApplicable)
  }
  const accepted: string[] = []
  for (const p of take) {
    try {
      await acceptProposal(db, p.id, actor)
      accepted.push(p.groupId)
    } catch (e) {
      if (!(e instanceof DecisionInvalidError) && !(e instanceof ConflictError)) throw e
      skipped.push({ proposalId: p.id, groupId: p.groupId, reason: 'invalid' })
    }
  }
  return { accepted, skipped }
}

/**
 * A stored regression made ready to show: each commit gets a link to the code host, and when the
 * rule's text changed, the text before and after.
 */
export async function regressionView(db: Db, itemId: string, regression: StoredRegression) {
  const [row] = await db.select({
    groupId: checklistItems.groupId, versionId: checklists.benchmarkVersionId, upgradedFromId: checklists.upgradedFromId,
    fullPath: repositories.fullPath, hostKind: codeHosts.kind, hostUrl: codeHosts.baseUrl,
  }).from(checklistItems).innerJoin(checklists, eq(checklistItems.checklistId, checklists.id)).innerJoin(repositories, eq(checklists.repositoryId, repositories.id))
    .leftJoin(codeHosts, eq(codeHosts.id, repositories.codeHostId)).where(eq(checklistItems.id, itemId))
  const links = row?.hostKind && row.hostUrl ? webLinks(row.hostKind as CodeHostKind, row.hostUrl, row.fullPath) : null
  let ruleText: { before: string; after: string } | null = null
  if (row?.upgradedFromId && regression.causes.includes('stig_changed')) {
    const [before] = await db.select({ versionId: checklists.benchmarkVersionId }).from(checklists).where(eq(checklists.id, row.upgradedFromId))
    const text = async (versionId: string) => (await db.select({ checkText: rules.checkText }).from(rules).where(and(eq(rules.benchmarkVersionId, versionId), eq(rules.groupId, row.groupId))))[0]?.checkText ?? ''
    if (before) ruleText = { before: await text(before.versionId), after: await text(row.versionId) }
  }
  return {
    ...regression,
    requestName: CHANGE_REQUEST_NAME[(row?.hostKind as CodeHostKind | null) ?? 'github'],
    commits: regression.commits.map((c) => ({ ...c, url: links?.commit(c.sha) ?? null, prUrl: links && c.prNumber ? links.changeRequest(c.prNumber) : null })),
    ruleText,
  }
}

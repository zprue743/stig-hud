import { verifyAssessment, type Assessment } from '@astra/core'
import type { ScanResult } from '@astra/ai'
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm'
import { codeHostFor } from '../codehost'
import type { CodeHost } from '../codehost/types'
import type { Db } from '../db/client'
import { checklistItems, checklists, proposals, repositories, scanEvents, scans } from '../db/schema'
import { BadRequestError, CitationsInvalidError, ConflictError, NotFoundError } from '../utils/errors'
import { repoRef } from './fixes'
import { announceScan, recordResults } from './scans'

export interface AgentDeps { host?: (db: Db, codeHostId: string) => Promise<CodeHost> }
let deps: AgentDeps = {}
export function setAgentDeps(next: AgentDeps): void { deps = next }

/** More citations than this is not evidence, it is a file listing. */
export const MAX_CITATIONS = 20

/** Answers of one review that arrive further apart than this are shown as two. */
const SAME_REVIEW_MS = 4 * 3_600_000

type Outcome = 'proposed' | 'reconfirmed' | 'needs_a_person'
export interface AgentProposal { outcome: Outcome; proposalId: string | null; scanId: string; commit: string; message: string }
/** Who is answering: the token it came with, what the agent calls itself, and its own ID for this sitting. */
export interface AgentIdentity { name?: string; reviewId?: string; tokenId?: string; tokenName?: string }

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
/** An agent sends several answers at once; those of one review take turns. */
const oneAtATime = (tx: Tx, key: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`)

/** The Scans page entry this answer belongs to: the review's own, for the same commit, or a new one. */
async function reviewEntry(db: Db, at: { repositoryId: string; checklistId: string; ref: string; commit: string; groupId: string }, userId: string, agent: AgentIdentity): Promise<string> {
  return db.transaction(async (tx) => {
    if (agent.reviewId) {
      await oneAtATime(tx, agent.reviewId)
      const [open] = await tx.select({ id: scans.id, scope: scans.scope }).from(scans).where(and(
        eq(scans.agentReviewId, agent.reviewId), eq(scans.trigger, 'agent'), eq(scans.checklistId, at.checklistId), eq(scans.commitSha, at.commit), eq(scans.startedBy, userId),
        gt(scans.finishedAt, new Date(Date.now() - SAME_REVIEW_MS)),
      )).orderBy(desc(scans.createdAt)).limit(1)
      if (open) {
        const groupIds = [...new Set([...(open.scope as { groupIds: string[] }).groupIds, at.groupId])]
        await tx.update(scans).set({ scope: { kind: 'rules', groupIds }, finishedAt: new Date(), updatedAt: new Date() }).where(eq(scans.id, open.id))
        return open.id
      }
    }
    const name = agent.name ?? agent.tokenName ?? null
    const [made] = await tx.insert(scans).values({
      repositoryId: at.repositoryId, checklistId: at.checklistId, ref: at.ref, commitSha: at.commit, trigger: 'agent', scope: { kind: 'rules', groupIds: [at.groupId] },
      state: 'completed', tokenBudget: 0, counters: { planned: 1 }, models: { assess: name ?? 'An outside agent, through the API' }, startedBy: userId, finishedAt: new Date(),
      agentName: name, agentTokenId: agent.tokenId ?? null, agentReviewId: agent.reviewId ?? null,
    }).returning({ id: scans.id })
    return made!.id
  })
}

/** Adds one answer to a review's entry and counts its rules again, each by its latest answer. */
async function noteAnswer(db: Db, scanId: string, a: Assessment, outcome: Outcome): Promise<void> {
  await db.transaction(async (tx) => {
    await oneAtATime(tx, scanId)
    const events = await tx.select({ seq: scanEvents.seq, kind: scanEvents.kind, payload: scanEvents.payload }).from(scanEvents).where(eq(scanEvents.scanId, scanId)).orderBy(asc(scanEvents.seq))
    const answer = { groupId: a.groupId, status: a.status, confidence: a.confidence, outcome }
    const latest = new Map([...events.filter((e) => e.kind === 'answer').map((e) => e.payload as typeof answer), answer].map((p) => [p.groupId, p]))
    const count = (test: (p: typeof answer) => boolean) => [...latest.values()].filter(test).length
    const seq = events.at(-1)?.seq ?? 0
    await tx.insert(scanEvents).values([
      { scanId, seq: seq + 1, kind: 'answer', payload: answer },
      { scanId, seq: seq + 2, kind: 'finished', payload: { state: 'completed', proposals: count((p) => p.outcome === 'proposed'), reconfirmed: count((p) => p.outcome === 'reconfirmed'), manualReview: count((p) => p.outcome === 'needs_a_person'), undetermined: [], reasons: {}, modelFailures: [] } },
    ])
    const counters = { planned: latest.size, answered: latest.size, assessed: latest.size, open: count((p) => p.status === 'open'), notAFinding: count((p) => p.status === 'not_a_finding'), notApplicable: count((p) => p.status === 'not_applicable'), undetermined: 0 }
    await tx.update(scans).set({ counters, updatedAt: new Date() }).where(eq(scans.id, scanId))
  })
}

/**
 * Takes one answer from an outside agent and treats it exactly as a scan's (spec 12.2): every
 * citation is checked against the code at the ref, and what comes out is a proposal for a reviewer,
 * never a status. A CAT I "Not a finding" is not even proposed (spec 5.4): the item is flagged.
 *
 * It is recorded under a scan with the trigger `agent`, so the proposal has the same history and the
 * same review screens as any other. The answers of one review on one commit share that scan.
 */
export async function proposeFromAgent(db: Db, input: { repositoryId: string; ref?: string; assessment: Assessment }, userId: string, agent: AgentIdentity = {}): Promise<AgentProposal> {
  const a = input.assessment
  if (a.citations.length > MAX_CITATIONS) throw new BadRequestError(`Give at most ${MAX_CITATIONS} citations.`)
  const [repo] = await db.select().from(repositories).where(eq(repositories.id, input.repositoryId))
  if (!repo) throw new NotFoundError()
  if (!repo.codeHostId) throw new ConflictError('This repository is not connected to a code host, so citations cannot be checked against its code.')
  const [checklist] = await db.select({ id: checklists.id }).from(checklists).where(and(eq(checklists.repositoryId, repo.id), eq(checklists.state, 'active'))).orderBy(desc(checklists.createdAt)).limit(1)
  if (!checklist) throw new ConflictError('This repository has no checklist yet.')
  const [item] = await db.select({ id: checklistItems.id }).from(checklistItems).where(and(eq(checklistItems.checklistId, checklist.id), eq(checklistItems.groupId, a.groupId)))
  if (!item) throw new NotFoundError(`${a.groupId} is not in this repository's checklist.`)

  const host = await (deps.host ?? codeHostFor)(db, repo.codeHostId)
  const ref = input.ref ?? repo.defaultBranch
  const commit = await host.resolveRef(repoRef(repo), ref)
  const files = new Map<string, string | null>()
  for (const path of new Set(a.citations.map((c) => c.path))) files.set(path, await host.readFile(repoRef(repo), commit, path))
  const checked = verifyAssessment(a, (path) => files.get(path) ?? null)
  if (checked.dropped.length) {
    throw new CitationsInvalidError('A citation does not match the code at that commit. Nothing was proposed.', checked.dropped.map((d) => ({ path: d.citation.path, startLine: d.citation.startLine, reason: d.reason })))
  }
  if (checked.assessment.status === 'undetermined') throw new CitationsInvalidError('Open and Not a finding need at least one citation from the code. Nothing was proposed.', [])

  const scanId = await reviewEntry(db, { repositoryId: repo.id, checklistId: checklist.id, ref, commit, groupId: a.groupId }, userId, agent)
  const result: ScanResult = { state: 'completed', profileFacts: {} as ScanResult['profileFacts'], profileNotes: '', assessments: [checked.assessment], undetermined: [], reasons: {}, verify: {}, modelFailures: [], tokens: 0 }
  const counts = await recordResults(db, scanId, result, commit)
  const outcome: Outcome = counts.proposals ? 'proposed' : counts.manualReview ? 'needs_a_person' : 'reconfirmed'
  await noteAnswer(db, scanId, checked.assessment, outcome)
  await announceScan(db, { id: scanId, checklistId: checklist.id, repositoryId: repo.id }, 'scan.finished')
  if (outcome === 'needs_a_person') return { outcome, proposalId: null, scanId, commit, message: 'Not a finding on a CAT I rule is not proposed by an agent. The item is flagged for a person to decide.' }
  if (outcome === 'reconfirmed') return { outcome, proposalId: null, scanId, commit, message: 'The item already has this status. The answer was noted in its history.' }
  const [proposal] = await db.select({ id: proposals.id }).from(proposals).where(and(eq(proposals.scanId, scanId), eq(proposals.checklistItemId, item.id))).orderBy(desc(proposals.createdAt)).limit(1)
  return { outcome, proposalId: proposal!.id, scanId, commit, message: 'Proposed. A reviewer decides whether to accept it.' }
}

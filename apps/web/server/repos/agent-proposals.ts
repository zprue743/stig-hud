import { verifyAssessment, type Assessment } from '@astra/core'
import type { ScanResult } from '@astra/ai'
import { and, desc, eq } from 'drizzle-orm'
import { codeHostFor } from '../codehost'
import type { CodeHost } from '../codehost/types'
import type { Db } from '../db/client'
import { checklistItems, checklists, proposals, repositories, scans } from '../db/schema'
import { BadRequestError, CitationsInvalidError, ConflictError, NotFoundError } from '../utils/errors'
import { repoRef } from './fixes'
import { recordResults } from './scans'

export interface AgentDeps { host?: (db: Db, codeHostId: string) => Promise<CodeHost> }
let deps: AgentDeps = {}
export function setAgentDeps(next: AgentDeps): void { deps = next }

/** More citations than this is not evidence, it is a file listing. */
export const MAX_CITATIONS = 20

export interface AgentProposal { outcome: 'proposed' | 'reconfirmed' | 'needs_a_person'; proposalId: string | null; commit: string; message: string }

/**
 * Takes one answer from an outside agent and treats it exactly as a scan's (spec 12.2): every
 * citation is checked against the code at the ref, and what comes out is a proposal for a reviewer,
 * never a status. A CAT I "Not a finding" is not even proposed (spec 5.4): the item is flagged.
 *
 * It is recorded as a one-rule scan with the trigger `agent`, so the proposal has the same history
 * and the same review screens as any other.
 */
export async function proposeFromAgent(db: Db, input: { repositoryId: string; ref?: string; assessment: Assessment }, userId: string): Promise<AgentProposal> {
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

  const now = new Date()
  const [scan] = await db.insert(scans).values({
    repositoryId: repo.id, checklistId: checklist.id, ref, commitSha: commit, trigger: 'agent', scope: { kind: 'rules', groupIds: [a.groupId] },
    state: 'completed', tokenBudget: 0, counters: { planned: 1, assessed: 1 }, models: { assess: 'An outside agent, through the API' }, startedBy: userId, finishedAt: now,
  }).returning({ id: scans.id })
  const result: ScanResult = { state: 'completed', profileFacts: {} as ScanResult['profileFacts'], profileNotes: '', assessments: [checked.assessment], undetermined: [], reasons: {}, verify: {}, modelFailures: [], tokens: 0 }
  const counts = await recordResults(db, scan!.id, result, commit)
  const [proposal] = await db.select({ id: proposals.id }).from(proposals).where(eq(proposals.scanId, scan!.id))
  if (proposal) return { outcome: 'proposed', proposalId: proposal.id, commit, message: 'Proposed. A reviewer decides whether to accept it.' }
  if (counts.manualReview) return { outcome: 'needs_a_person', proposalId: null, commit, message: 'Not a finding on a CAT I rule is not proposed by an agent. The item is flagged for a person to decide.' }
  return { outcome: 'reconfirmed', proposalId: null, commit, message: 'The item already has this status. The answer was noted in its history.' }
}

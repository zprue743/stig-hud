import {
  loadPack, overlayFor, planRules, runScan as realRunScan, scannable,
  type Model, type ModelRoleName, type Pack, type ScanEvent, type ScanInput, type ScanResult, type ScanScope, type Workspace,
} from '@astra/ai'
import { explainRegression, isCatI, MANUAL_REVIEW_TEXT, needsCloserLook, offerFor, type Assessment, type CommitInfo, type Fact, type FactValue, type Regression } from '@astra/core'
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, ne, notInArray, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { checklistItems, checklists, evidence, fixes, itemEvents, proposals, repositories, rules as rulesTable, scanEvents, scans, teams, users } from '../db/schema'
import { codeHostFor } from '../codehost'
import { compareCommits, touchedPaths } from '../codehost/compare'
import { fetchSnapshot } from '../codehost/snapshot'
import { getBoss } from '../jobs/boss'
import { publish } from '../utils/bus'
import { ConflictError, NotFoundError, RoleNotConfiguredError } from '../utils/errors'
import { readPackMeta } from '../utils/pack'
import { getRules, getVersion } from './catalog'
import { resolveRole } from './providers'
import { getSettings } from './settings'

export type ScanTrigger = 'manual' | 'push' | 'pull_request' | 'weekly' | 'fix_verification' | 'agent'
/** Runs that are not a scan of the repository's own branch: a change request preview, and a review done by an outside agent. Later scans do not compare with them. */
const SIDE_TRIGGERS: ScanTrigger[] = ['pull_request', 'agent']
export type ScanRow = typeof scans.$inferSelect
export type ScanState = 'queued' | 'running' | 'completed' | 'budget_exhausted' | 'stopped' | 'failed'
/** What is stored for a scan's scope. A changed-files scope is filled in when the job knows what changed. */
export type StoredScope = { kind: 'full' } | { kind: 'changed' } | { kind: 'rules'; groupIds: string[] }

/** Files no model is ever shown, whatever the installation's own list says (spec 7.1). */
export const ALWAYS_EXCLUDED = ['.env*', '**/.env*', '**/secrets/**', '**/*.pem', '**/*.key', '**/*.p12', '*.pem', '*.key', '*.p12']
export const SCAN_QUEUE = 'scan'

export interface RoleModel { model: Model; label: string; providerConfigId?: string; modelId?: string }
export interface Snapshot { commit: string; workspace: Workspace; /** Null when there is nothing to compare with, or the host could not say. */ changedPaths: string[] | null }

/** Seams for tests, and the place the job's collaborators are wired. */
export interface ScanDeps {
  enqueue?: (scanId: string) => Promise<void>
  pack?: (slug: string) => Promise<Pack>
  models?: (db: Db, depth: 'standard' | 'deep') => Promise<Record<ModelRoleName, RoleModel>>
  snapshot?: (db: Db, scan: ScanRow, since: string | null) => Promise<Snapshot>
  runScan?: (input: ScanInput, onEvent: (e: ScanEvent) => void) => Promise<ScanResult>
  compare?: (db: Db, scan: ScanRow, from: string, to: string) => Promise<{ changedFiles: string[]; commits: CommitInfo[] }>
}
let deps: ScanDeps = {}
export function setScanDeps(next: ScanDeps): void { deps = next }

const packs = new Map<string, Promise<Pack>>()
async function defaultPack(slug: string): Promise<Pack> {
  if (!packs.has(slug)) packs.set(slug, loadPack(readPackMeta(slug).dir))
  return packs.get(slug)!
}

async function defaultModels(db: Db, depth: 'standard' | 'deep'): Promise<Record<ModelRoleName, RoleModel>> {
  const assess = await resolveRole(db, 'assess')
  // The profile role falls back to the assess model, so one choice is enough to start scanning.
  const profile = await resolveRole(db, 'profile').catch((e) => { if (e instanceof RoleNotConfiguredError) return assess; throw e })
  // The second review is needed in every scan for CAT I results; without its own model it is done by the assess model.
  const verify = await resolveRole(db, 'verify').catch((e) => { if (e instanceof RoleNotConfiguredError) return assess; throw e })
  void depth
  return { profile, assess, verify }
}

async function defaultSnapshot(db: Db, scan: ScanRow, since: string | null): Promise<Snapshot> {
  const [repo] = await db.select().from(repositories).where(eq(repositories.id, scan.repositoryId))
  if (!repo) throw new NotFoundError()
  if (!repo.codeHostId) throw new Error('This repository is not connected to a code host, so there is nothing to scan. Connect it under Admin, Code hosts.')
  const host = await codeHostFor(db, repo.codeHostId)
  const ref = { codeHostId: repo.codeHostId, externalId: repo.externalId, fullPath: repo.fullPath, installationId: repo.installationId ?? undefined }
  const commit = await host.resolveRef(ref, scan.ref)
  const settings = await getSettings(db)
  const workspace = await fetchSnapshot(host, ref, commit, { exclude: [...ALWAYS_EXCLUDED, ...settings.exclusionGlobs] })
  let changedPaths: string[] | null = null
  if (since) {
    try {
      const c = since === commit ? null : await host.compare(ref, since, commit)
      // A change too large for the host to list in full cannot say what to leave out, so everything is scanned.
      changedPaths = !c ? [] : c.incomplete ? null : touchedPaths(c)
    } catch {
      changedPaths = null // The earlier commit may be gone (a force push). Scan everything.
    }
  }
  return { commit, workspace, changedPaths }
}

async function defaultCompare(db: Db, scan: ScanRow, from: string, to: string) {
  const [repo] = await db.select().from(repositories).where(eq(repositories.id, scan.repositoryId))
  if (!repo?.codeHostId) throw new NotFoundError()
  const host = await codeHostFor(db, repo.codeHostId)
  return compareCommits(host, { codeHostId: repo.codeHostId, externalId: repo.externalId, fullPath: repo.fullPath, installationId: repo.installationId ?? undefined }, from, to)
}

export const scanDeps = () => ({
  compare: deps.compare ?? defaultCompare,
  enqueue: deps.enqueue ?? (async (scanId: string) => { await getBoss().send(SCAN_QUEUE, { scanId }, { expireInSeconds: 6 * 3600, retryLimit: 0 }) }),
  pack: deps.pack ?? defaultPack,
  models: deps.models ?? defaultModels,
  snapshot: deps.snapshot ?? defaultSnapshot,
  runScan: deps.runScan ?? realRunScan,
})

async function teamOf(db: Db, repositoryId: string): Promise<string | null> {
  const [r] = await db.select({ teamId: repositories.teamId }).from(repositories).where(eq(repositories.id, repositoryId))
  return r?.teamId ?? null
}
export async function announceScan(db: Pick<Db, 'execute' | 'select'>, scan: Pick<ScanRow, 'id' | 'checklistId' | 'repositoryId'>, type: 'scan.progress' | 'scan.finished'): Promise<void> {
  await publish(db, { type, scanId: scan.id, checklistId: scan.checklistId, teamId: await teamOf(db as Db, scan.repositoryId) })
}

/** The checklist a repository's scans work on: its newest active one. */
export async function activeChecklist(db: Db, repositoryId: string) {
  const [c] = await db.select().from(checklists).where(and(eq(checklists.repositoryId, repositoryId), eq(checklists.state, 'active'))).orderBy(desc(checklists.createdAt)).limit(1)
  return c ?? null
}

export interface StartScanRequest {
  repositoryId: string
  ref: string
  /** Everything, what changed since the last completed scan, or these rules (group IDs). */
  scope: 'full' | 'changed' | string[]
  depth: 'standard' | 'deep'
  trigger: ScanTrigger
  tokenBudget?: number
  /** For a `pull_request` scan: the request it reads and comments on. */
  changeRequestNumber?: number
  /** The coding agent that asked for the scan, and the API token it used. */
  agent?: { name: string; tokenId: string }
}

/**
 * Queues a scan. Refuses up front what would otherwise fail later: no checklist, a selected rule
 * a scan cannot assess, or no usable model chosen for scanning.
 */
/** Refuses a new scan once the team's scans this calendar month (UTC) have used its token limit. No limit set means no ceiling. */
export async function assertWithinMonthlyLimit(db: Db, repositoryId: string, now: Date = new Date()): Promise<void> {
  const [team] = await db.select({ id: teams.id, limit: teams.monthlyTokenLimit }).from(repositories).innerJoin(teams, eq(teams.id, repositories.teamId)).where(eq(repositories.id, repositoryId))
  if (!team?.limit) return
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const [used] = await db.select({ tokens: sql<number>`coalesce(sum(${scans.tokensUsed}), 0)::bigint` }).from(scans).innerJoin(repositories, eq(repositories.id, scans.repositoryId))
    .where(and(eq(repositories.teamId, team.id), gte(scans.createdAt, monthStart)))
  // Drafting and re-assessing fixes spends the same tokens, so it counts toward the same limit.
  const [fixed] = await db.select({ tokens: sql<number>`coalesce(sum(${fixes.tokensUsed}), 0)::bigint` }).from(fixes).innerJoin(repositories, eq(repositories.id, fixes.repositoryId))
    .where(and(eq(repositories.teamId, team.id), gte(fixes.createdAt, monthStart)))
  if (Number(used?.tokens ?? 0) + Number(fixed?.tokens ?? 0) >= team.limit) {
    throw new ConflictError(`This team has used its monthly token limit of ${team.limit.toLocaleString('en-US')} tokens. An admin can raise the limit, or scanning resumes next month.`)
  }
}

export async function startScan(db: Db, req: StartScanRequest, actorId: string | null): Promise<string> {
  const checklist = await activeChecklist(db, req.repositoryId)
  if (!checklist) throw new NotFoundError('This repository has no checklist yet. Create one before scanning.')
  const d = scanDeps()
  let scope: StoredScope = req.scope === 'full' ? { kind: 'full' } : req.scope === 'changed' ? { kind: 'changed' } : { kind: 'rules', groupIds: [...new Set(req.scope)] }
  if (scope.kind === 'rules') {
    if (scope.groupIds.length === 0) scope = { kind: 'full' }
    else {
      const version = await getVersion(db, checklist.benchmarkVersionId)
      if (!version) throw new NotFoundError()
      planRules(await getRules(db, version.id), await d.pack(version.slug), scope) // throws NotScannableError
    }
  }
  await assertWithinMonthlyLimit(db, req.repositoryId)
  const models = await d.models(db, req.depth)
  const settings = await getSettings(db)
  const labels: Record<string, string> = { profile: models.profile.label, assess: models.assess.label, verify: models.verify.label }
  const [row] = await db.insert(scans).values({
    repositoryId: req.repositoryId, checklistId: checklist.id, ref: req.ref.trim() || 'HEAD', trigger: req.trigger, scope, depth: req.depth,
    tokenBudget: req.tokenBudget ?? settings.defaultTokenBudget, models: labels, startedBy: actorId, changeRequestNumber: req.changeRequestNumber ?? null,
    agentName: req.agent?.name ?? null, agentTokenId: req.agent?.tokenId ?? null,
  }).onConflictDoNothing().returning()
  // The only conflict possible is a second unfinished scan by the same token.
  if (!row) throw new ConflictError('A scan this token started here has not finished yet. Follow or stop that one first.')
  try {
    await d.enqueue(row.id)
  } catch (e) {
    // A scan no worker will ever see must not look as if it were waiting its turn.
    await db.update(scans).set({ state: 'failed', error: 'The scan could not be queued.', finishedAt: new Date(), updatedAt: new Date() }).where(eq(scans.id, row.id))
    throw e
  }
  await announceScan(db, row, 'scan.progress')
  return row.id
}

/** Why a scan left a rule without an answer when it never got to look at it. Such a rule has not been evaluated. */
const NEVER_REACHED = new Set(['budget', 'stopped', 'provider_error'])

/**
 * The rules of a checklist that a person or a scan has evaluated: a status other than Not reviewed, a
 * proposal in any state, a flag for a decision, or a scan that assessed the rule and could not settle it.
 * A rule a scan was cut off before reaching is not among them.
 */
export async function evaluatedRules(db: Db, checklistId: string): Promise<Set<string>> {
  const done = new Set<string>()
  const items = await db.select({ id: checklistItems.id, groupId: checklistItems.groupId, status: checklistItems.status, needsDecision: checklistItems.needsDecision }).from(checklistItems).where(eq(checklistItems.checklistId, checklistId))
  const proposed = new Set((await db.selectDistinct({ id: proposals.checklistItemId }).from(proposals).innerJoin(checklistItems, eq(proposals.checklistItemId, checklistItems.id)).where(eq(checklistItems.checklistId, checklistId))).map((p) => p.id))
  for (const i of items) if (i.status !== 'not_reviewed' || i.needsDecision || proposed.has(i.id)) done.add(i.groupId)
  const finished = await db.select({ payload: scanEvents.payload }).from(scanEvents).innerJoin(scans, eq(scanEvents.scanId, scans.id)).where(and(eq(scans.checklistId, checklistId), eq(scanEvents.kind, 'finished')))
  for (const f of finished) {
    const p = f.payload as { undetermined?: unknown; reasons?: Record<string, unknown> }
    for (const g of Array.isArray(p.undetermined) ? p.undetermined : []) {
      if (typeof g === 'string' && !NEVER_REACHED.has(String(p.reasons?.[g] ?? 'no_answer'))) done.add(g)
    }
  }
  return done
}

/** The scope the pipeline runs: a changed-files scope needs what changed, earlier evidence and the rules never assessed. */
export async function resolveScope(db: Db, scan: ScanRow, changedPaths: string[] | null): Promise<ScanScope> {
  const stored = scan.scope as StoredScope
  if (stored.kind !== 'changed') return stored
  if (changedPaths === null) return { kind: 'full' }
  const items = await db.select({ id: checklistItems.id, groupId: checklistItems.groupId, status: checklistItems.status }).from(checklistItems).where(eq(checklistItems.checklistId, scan.checklistId)).orderBy(checklistItems.groupId)
  const proposed = new Set((await db.selectDistinct({ id: proposals.checklistItemId }).from(proposals).innerJoin(checklistItems, eq(proposals.checklistItemId, checklistItems.id)).where(eq(checklistItems.checklistId, scan.checklistId))).map((p) => p.id))
  const cited = await db.select({ groupId: checklistItems.groupId, path: evidence.path }).from(evidence).innerJoin(checklistItems, eq(evidence.checklistItemId, checklistItems.id))
    .where(and(eq(checklistItems.checklistId, scan.checklistId), eq(evidence.kind, 'code'), isNotNull(evidence.path)))
  const priorEvidencePaths: Record<string, string[]> = {}
  for (const c of cited) (priorEvidencePaths[c.groupId] ??= []).push(c.path!)
  return { kind: 'changed', changedPaths, priorEvidencePaths, neverAssessed: items.filter((i) => i.status === 'not_reviewed' && !proposed.has(i.id)).map((i) => i.groupId) }
}

/** A completed scan that a later changed-files scan can start from. One of selected rules cannot: what changed before it was never looked at for the others. */
const isBaseline = () => and(eq(scans.state, 'completed'), notInArray(scans.trigger, SIDE_TRIGGERS), sql`${scans.scope}->>'kind' in ('full', 'changed')`)

/** The commit of the newest completed scan of the same checklist that covered everything, to compare a changed-files scan with. */
export async function lastCompletedCommit(db: Db, scan: ScanRow): Promise<string | null> {
  const [last] = await db.select({ commitSha: scans.commitSha }).from(scans)
    .where(and(eq(scans.checklistId, scan.checklistId), isBaseline(), ne(scans.id, scan.id), isNotNull(scans.commitSha))).orderBy(desc(scans.finishedAt)).limit(1)
  return last?.commitSha ?? null
}

/** A regression as it is stored on a proposal. `compared` is false when the two commits could not be compared, so code changes are unknown. */
export type StoredRegression = Regression & { compared: boolean; modelFrom: string; modelTo: string }
export interface RecordOptions {
  /** What changed between two commits of the scanned repository. Left out, or failing, the explanation says the commits were not compared. */
  compare?: (from: string, to: string) => Promise<{ changedFiles: string[]; commits: CommitInfo[] }>
  /** The rule pack the scan ran with, for the profile facts each rule depends on. */
  pack?: Pack
}

/**
 * Explains each result that turns a Not a finding answer into Open (spec 8.1), from facts only:
 * git between the commit of the earlier answer and the scanned commit, the rule's text, the system
 * profile and the model, each compared with the scan before this one.
 */
async function explainRegressions(db: Db, scan: ScanRow, result: ScanResult, commit: string, versionId: string, opts: RecordOptions): Promise<Map<string, StoredRegression>> {
  const out = new Map<string, StoredRegression>()
  const opened = new Map(result.assessments.filter((a) => a.status === 'open').map((a) => [a.groupId, a] as [string, Assessment]))
  if (opened.size === 0) return out
  const items = await db.select().from(checklistItems).where(and(eq(checklistItems.checklistId, scan.checklistId), eq(checklistItems.status, 'not_a_finding'), inArray(checklistItems.groupId, [...opened.keys()])))
  if (items.length === 0) return out

  const cited = await db.select({ itemId: evidence.checklistItemId, path: evidence.path }).from(evidence).where(and(inArray(evidence.checklistItemId, items.map((i) => i.id)), eq(evidence.kind, 'code'), isNotNull(evidence.path)))
  const current = await db.select({ groupId: rulesTable.groupId, stigId: rulesTable.stigId, contentHash: rulesTable.contentHash }).from(rulesTable).where(and(eq(rulesTable.benchmarkVersionId, versionId), inArray(rulesTable.groupId, items.map((i) => i.groupId))))
  // The rule text an answer was given against differs only when the checklist moved to a new release and the rule was flagged as changed.
  const [list] = await db.select({ upgradedFromId: checklists.upgradedFromId }).from(checklists).where(eq(checklists.id, scan.checklistId))
  const [before] = list?.upgradedFromId ? await db.select({ versionId: checklists.benchmarkVersionId }).from(checklists).where(eq(checklists.id, list.upgradedFromId)) : []
  const flagged = items.filter((i) => i.needsRereview && i.rereviewReason === 'rule_changed').map((i) => i.groupId)
  const earlier = before && flagged.length ? await db.select({ groupId: rulesTable.groupId, contentHash: rulesTable.contentHash }).from(rulesTable).where(and(eq(rulesTable.benchmarkVersionId, before.versionId), inArray(rulesTable.groupId, flagged))) : []
  const [previous] = await db.select({ models: scans.models, packHash: scans.packHash, profileSnapshot: scans.profileSnapshot }).from(scans)
    .where(and(eq(scans.checklistId, scan.checklistId), eq(scans.state, 'completed'), notInArray(scans.trigger, SIDE_TRIGGERS), ne(scans.id, scan.id))).orderBy(desc(scans.finishedAt)).limit(1)
  const profileTo = result.profileFacts
  const profileFrom = ((previous?.profileSnapshot as { facts?: Record<Fact, FactValue> } | null)?.facts ?? profileTo)
  const modelTo = (scan.models as Record<string, string>).assess ?? ''
  const modelFrom = (previous?.models as Record<string, string> | undefined)?.assess ?? modelTo

  const compared = new Map<string, Awaited<ReturnType<NonNullable<RecordOptions['compare']>>> | null>()
  for (const item of items) {
    const from = item.reviewedCommit ?? ''
    if (from && from !== commit && opts.compare && !compared.has(from)) {
      // A host that is down must not stop the scan's results from being recorded.
      compared.set(from, await opts.compare(from, commit).catch(() => null))
    }
    // The same commit scanned again: the code is known not to have changed.
    const diff = from && from === commit ? { changedFiles: [], commits: [] } : (compared.get(from) ?? null)
    const rule = current.find((r) => r.groupId === item.groupId)
    const overlay = rule && opts.pack ? opts.pack.overlay.get(rule.stigId) : undefined
    const hashNow = rule?.contentHash ?? ''
    const regression = explainRegression({
      fromCommit: from, toCommit: commit, changedFiles: diff?.changedFiles ?? [], commits: diff?.commits ?? [],
      priorEvidencePaths: cited.filter((c) => c.itemId === item.id).map((c) => c.path!), newCitationPaths: opened.get(item.groupId)!.citations.map((c) => c.path),
      ruleHashFrom: flagged.includes(item.groupId) ? (earlier.find((r) => r.groupId === item.groupId)?.contentHash ?? '') : hashNow, ruleHashTo: hashNow,
      dependsOnFacts: Object.keys(overlay?.notApplicableWhen ?? {}) as Fact[], profileFrom, profileTo,
      modelFrom, modelTo, packHashFrom: previous?.packHash ?? scan.packHash ?? '', packHashTo: scan.packHash ?? '',
    })
    out.set(item.groupId, { ...regression, compared: diff !== null, modelFrom, modelTo })
  }
  return out
}

/**
 * Turns a scan's assessments into proposals for a person to review. A scan never changes an item's
 * status. A result that agrees with the current answer only notes that it still holds at this commit.
 *
 * Not a finding on a CAT I rule is proposed only when the safeguard's conditions hold (spec 5.4);
 * otherwise the item is flagged for a person to decide, with the reasons and the scan's notes kept.
 */
export async function recordResults(db: Db, scanId: string, result: ScanResult, commit: string, opts: RecordOptions = {}): Promise<{ proposals: number; reconfirmed: number; manualReview: number }> {
  const [scan] = await db.select().from(scans).where(eq(scans.id, scanId))
  if (!scan) throw new NotFoundError()
  const teamId = await teamOf(db, scan.repositoryId)
  // Proposals are accepted against the commit the scan read.
  if (scan.commitSha !== commit) await db.update(scans).set({ commitSha: commit }).where(eq(scans.id, scanId))
  const decided = result.assessments.filter((a) => a.status !== 'undetermined')
  if (decided.length === 0) return { proposals: 0, reconfirmed: 0, manualReview: 0 }
  const [checklist] = await db.select({ versionId: checklists.benchmarkVersionId }).from(checklists).where(eq(checklists.id, scan.checklistId))
  const severity = new Map((checklist ? await getRules(db, checklist.versionId) : []).map((r) => [r.groupId, r.severity]))
  const regressions = checklist ? await explainRegressions(db, scan, result, commit, checklist.versionId, opts) : new Map<string, StoredRegression>()
  return db.transaction(async (tx) => {
    const items = new Map((await tx.select().from(checklistItems).where(and(eq(checklistItems.checklistId, scan.checklistId), inArray(checklistItems.groupId, decided.map((a) => a.groupId))))).map((i) => [i.groupId, i]))
    const out = { proposals: 0, reconfirmed: 0, manualReview: 0 }
    for (const a of decided) {
      const item = items.get(a.groupId)
      if (!item) continue
      const rule = { severity: severity.get(a.groupId) ?? 'medium' }
      const override = { severityOverride: item.severityOverride as 'high' | 'medium' | 'low' | null }
      await tx.update(proposals).set({ state: 'superseded', updatedAt: new Date() }).where(and(eq(proposals.checklistItemId, item.id), eq(proposals.state, 'pending')))
      const flag = async (needsDecision: boolean, decisionReason: string) => {
        // A blocker a person raised for leadership is theirs to clear; a scan leaves it alone.
        if (item.decisionSource === 'person' || (item.needsDecision === needsDecision && item.decisionReason === decisionReason)) return
        await tx.update(checklistItems).set({ needsDecision, decisionReason, decisionSource: needsDecision ? 'scan' : null, version: item.version + 1 }).where(eq(checklistItems.id, item.id))
        await publish(tx, { type: 'item.changed', checklistId: scan.checklistId, groupId: a.groupId, version: item.version + 1, teamId })
      }
      if (a.status === item.status) {
        // No version bump: nothing a reviewer is looking at has changed.
        await tx.update(checklistItems).set({ reviewedCommit: commit }).where(eq(checklistItems.id, item.id))
        await tx.insert(itemEvents).values({ checklistItemId: item.id, actor: 'scan', kind: 'reconfirmed', payload: { scanId, commit, confidence: a.confidence } })
        out.reconfirmed++
      } else {
        const offer = offerFor(a, rule, override, result.verify[a.groupId] ?? { ran: false, agreed: false })
        if (offer.kind === 'manual_review') {
          const why = offer.reasons.map((r) => MANUAL_REVIEW_TEXT[r])
          await flag(true, `A scan answered Not a finding for this CAT I rule but did not propose it, because ${why.length > 1 ? `${why.slice(0, -1).join(', ')} and ${why.at(-1)}` : why[0]}. A wrong Not a finding on a CAT I rule hides a serious problem, so a person needs to decide.`)
          await tx.insert(itemEvents).values({ checklistItemId: item.id, actor: 'scan', kind: 'scan_needs_decision', payload: { scanId, commit, status: a.status, confidence: a.confidence, reasons: offer.reasons, rationale: a.rationale, findingDetails: a.findingDetails, citations: a.citations } })
          out.manualReview++
        } else {
          const flags: Record<string, boolean> = {}
          if (a.status === 'not_a_finding' && isCatI(rule, override)) flags.catI = true
          if (needsCloserLook(a)) flags.needsCloserLook = true
          // The explanation was worked out before this transaction; the answer may have changed since, so both are checked again.
          const regression = a.status === 'open' && item.status === 'not_a_finding' ? (regressions.get(a.groupId) ?? null) : null
          // With no code, rule or profile change behind it, a flip is as likely the model as the system (spec 8.1).
          const unexplained = regression?.compared && regression.causes.length === 1 && regression.causes[0] === 'nothing_relevant_changed'
          const confidence = unexplained && a.confidence === 'high' ? 'medium' : a.confidence
          const [p] = await tx.insert(proposals).values({ scanId, checklistItemId: item.id, status: a.status, confidence, rationale: a.rationale, draftFindingDetails: a.findingDetails, regression, flags }).returning({ id: proposals.id })
          if (a.citations.length) {
            await tx.insert(evidence).values(a.citations.map((c) => ({ proposalId: p!.id, kind: 'code', path: c.path, startLine: c.startLine, endLine: c.endLine, commitSha: commit, quote: c.quote, verified: true })))
          }
          await flag(false, '')
          out.proposals++
        }
      }
      await publish(tx, { type: 'proposal.changed', checklistId: scan.checklistId, groupId: a.groupId, teamId })
    }
    return out
  })
}

// Scans running in this process, so that a stop request can interrupt the model calls.
const running = new Map<string, AbortController>()
export const trackRunning = (scanId: string, c: AbortController) => running.set(scanId, c)
export const untrackRunning = (scanId: string) => running.delete(scanId)

/** Stops a queued or running scan. What a running scan has already assessed is still recorded. */
export async function stopScan(db: Db, scanId: string): Promise<void> {
  const [scan] = await db.select().from(scans).where(eq(scans.id, scanId))
  if (!scan) throw new NotFoundError()
  if (scan.state !== 'queued' && scan.state !== 'running') throw new ConflictError('This scan has already finished.')
  const controller = running.get(scanId)
  if (scan.state === 'running' && controller) {
    controller.abort() // The job records what it has and marks the scan stopped.
    return
  }
  await db.update(scans).set({ state: 'stopped', finishedAt: new Date(), updatedAt: new Date() }).where(and(eq(scans.id, scanId), inArray(scans.state, ['queued', 'running'])))
  await announceScan(db, scan, 'scan.finished')
}

/** How often the process running a scan says it is alive, and how long silence means it is gone. */
export const HEARTBEAT_EVERY_MS = 20_000
export const HEARTBEAT_STALE_MS = 3 * 60_000

/**
 * Finds scans that were cut off: marked `running`, but the process running them has not reported for
 * a while (or never did). Such a scan is queued again. Its snapshot and conversations are gone, so it
 * starts over, except for the rules it had already answered, which are kept. A scan another replica is still working on keeps reporting and is left alone.
 * Runs when a worker starts and every minute after.
 */
export async function resumeInterruptedScans(db: Db, now: Date = new Date()): Promise<number> {
  const stale = new Date(now.getTime() - HEARTBEAT_STALE_MS)
  const cut = (await db.select().from(scans).where(eq(scans.state, 'running')))
    .filter((scan) => !running.has(scan.id) && (!scan.heartbeatAt || scan.heartbeatAt < stale))
  for (const scan of cut) {
    // Cut off once is bad luck. Twice suggests the scan itself brings the process down, so it is not tried a third time.
    if (scan.interruptions >= 1) {
      await db.update(scans).set({ state: 'failed', error: 'The scan stopped unexpectedly twice and was not started again. The repository may be too large for this installation; try a scan of selected rules, or exclude large directories.', finishedAt: new Date(), updatedAt: new Date() }).where(eq(scans.id, scan.id))
      continue
    }
    // Guarded on the count, so two replicas noticing the same scan queue it once.
    const claimed = await db.update(scans).set({ state: 'queued', phase: null, counters: {}, error: null, heartbeatAt: null, interruptions: scan.interruptions + 1, updatedAt: new Date() })
      .where(and(eq(scans.id, scan.id), eq(scans.state, 'running'), eq(scans.interruptions, scan.interruptions))).returning({ id: scans.id })
    if (!claimed.length) continue
    // The answers recorded before the cut stay: the next run is given them and does not pay for those rules again.
    await db.delete(scanEvents).where(and(eq(scanEvents.scanId, scan.id), ne(scanEvents.kind, 'answer')))
    await scanDeps().enqueue(scan.id)
  }
  return cut.length
}

export async function getScan(db: Db, scanId: string): Promise<ScanRow | null> {
  const [scan] = await db.select().from(scans).where(eq(scans.id, scanId))
  return scan ?? null
}

/** The scan an API token started in this repository that has not finished, or null. */
export async function activeAgentScan(db: Db, repositoryId: string, tokenId: string): Promise<string | null> {
  const [s] = await db.select({ id: scans.id }).from(scans).where(and(eq(scans.repositoryId, repositoryId), eq(scans.agentTokenId, tokenId), inArray(scans.state, ['queued', 'running']))).limit(1)
  return s?.id ?? null
}

/** Whether a repository's checklist has a completed scan that a changed-files scan can compare with. */
export async function hasCompletedScan(db: Db, checklistId: string): Promise<boolean> {
  const [s] = await db.select({ id: scans.id }).from(scans).where(and(eq(scans.checklistId, checklistId), eq(scans.state, 'completed'), notInArray(scans.trigger, SIDE_TRIGGERS), isNotNull(scans.commitSha))).limit(1)
  return !!s
}

/** Scan counts per state, for a quick "is anything running" check. */
export async function scanStates(db: Db, checklistId: string): Promise<Record<string, number>> {
  const rows = await db.select({ state: scans.state, n: sql<number>`count(*)::int` }).from(scans).where(eq(scans.checklistId, checklistId)).groupBy(scans.state)
  return Object.fromEntries(rows.map((r) => [r.state, r.n]))
}

export type ScanView = ScanRow & { startedByName: string | null }
const withStarter = (db: Db) => db.select({ scan: scans, startedByName: users.name }).from(scans).leftJoin(users, eq(users.id, scans.startedBy))

/** A repository's scans, newest first. */
export async function listScans(db: Db, repositoryId: string, limit = 50): Promise<ScanView[]> {
  return (await withStarter(db).where(eq(scans.repositoryId, repositoryId)).orderBy(desc(scans.createdAt)).limit(limit)).map((r) => ({ ...r.scan, startedByName: r.startedByName }))
}

/** The scans of these teams' repositories that are waiting or running right now, newest first. */
export async function runningScans(db: Db, teamIds: string[]) {
  if (!teamIds.length) return []
  return db.select({ id: scans.id, repositoryId: scans.repositoryId, state: scans.state, phase: scans.phase, scope: scans.scope, counters: scans.counters, createdAt: scans.createdAt })
    .from(scans).innerJoin(repositories, eq(repositories.id, scans.repositoryId))
    .where(and(inArray(repositories.teamId, teamIds), inArray(scans.state, ['queued', 'running']))).orderBy(desc(scans.createdAt))
}

/** One scan with what it led to: the proposals it made and, once finished, its closing summary. */
export async function scanView(db: Db, scanId: string) {
  const [r] = await withStarter(db).where(eq(scans.id, scanId))
  if (!r) throw new NotFoundError()
  const made = await db.select({ id: proposals.id, groupId: checklistItems.groupId, status: proposals.status, confidence: proposals.confidence, state: proposals.state, flags: proposals.flags })
    .from(proposals).innerJoin(checklistItems, eq(checklistItems.id, proposals.checklistItemId)).where(eq(proposals.scanId, scanId)).orderBy(asc(checklistItems.groupId))
  const [finished] = await db.select({ payload: scanEvents.payload }).from(scanEvents).where(and(eq(scanEvents.scanId, scanId), eq(scanEvents.kind, 'finished'))).orderBy(desc(scanEvents.seq)).limit(1)
  return { ...r.scan, startedByName: r.startedByName, proposals: made, summary: (finished?.payload ?? null) as Record<string, unknown> | null }
}

/** A scan's events after `after`, in order. A reader that reconnects passes the last `seq` it saw. */
export async function listScanEvents(db: Db, scanId: string, after = 0, limit = 1000) {
  const events = await db.select({ seq: scanEvents.seq, at: scanEvents.at, worker: scanEvents.worker, kind: scanEvents.kind, payload: scanEvents.payload })
    .from(scanEvents).where(and(eq(scanEvents.scanId, scanId), gt(scanEvents.seq, after))).orderBy(asc(scanEvents.seq)).limit(limit)
  // An answer is stored whole so a restart can reuse it; the page needs only which rule and what was said.
  const outline = (p: unknown) => { const a = p as { groupId?: string; status?: string; confidence?: string }; return { groupId: a.groupId, status: a.status, confidence: a.confidence } }
  return { events: events.map((e) => (e.kind === 'answer' ? { ...e, payload: outline(e.payload) } : e)), last: events.at(-1)?.seq ?? after }
}

/** The answers a scan's workers recorded, whole, in the order they arrived. */
export async function savedAnswers(db: Db, scanId: string): Promise<Assessment[]> {
  const rows = await db.select({ payload: scanEvents.payload }).from(scanEvents).where(and(eq(scanEvents.scanId, scanId), eq(scanEvents.kind, 'answer'))).orderBy(asc(scanEvents.seq))
  return rows.flatMap((r) => { const a = (r.payload as { assessment?: Assessment }).assessment; return a ? [a] : [] })
}

/** What the new-scan form needs: where code will be sent, what can be scanned, and the defaults. */
export async function scanOptions(db: Db, repositoryId: string) {
  const [repo] = await db.select().from(repositories).where(eq(repositories.id, repositoryId))
  if (!repo) throw new NotFoundError()
  const d = scanDeps()
  const settings = await getSettings(db)
  const checklist = await activeChecklist(db, repositoryId)
  let models: Record<string, string> | null = null
  let notReadyReason: string | null = null
  try {
    const m = await d.models(db, 'standard')
    models = { profile: m.profile.label, assess: m.assess.label, verify: m.verify.label }
  } catch (e) {
    if (!(e instanceof RoleNotConfiguredError) && !(e instanceof Error && e.name === 'ModelUnavailableError')) throw e
    notReadyReason = e instanceof RoleNotConfiguredError ? 'No model has been chosen for scanning yet. An admin chooses one under Admin, AI providers.' : e.message
  }
  if (!checklist) notReadyReason = 'This repository has no checklist yet.'
  else if (!repo.codeHostId) notReadyReason ??= 'This repository is not connected to a code host, so there is no code to scan. An admin connects it under Admin, Code hosts.'
  let rules: { groupId: string; stigId: string; title: string; severity: string; family: string; scannable: boolean; evaluated: boolean }[] = []
  if (checklist) {
    const evaluated = await evaluatedRules(db, checklist.id)
    const version = await getVersion(db, checklist.benchmarkVersionId)
    if (version) {
      const pack = await d.pack(version.slug)
      rules = (await getRules(db, version.id)).map((r) => {
        const o = overlayFor(r, pack)
        return { groupId: r.groupId, stigId: r.stigId, title: r.title, severity: r.severity, family: o.family, scannable: scannable(o), evaluated: evaluated.has(r.groupId) }
      })
    }
  }
  const [last] = checklist ? await db.select({ id: scans.id, finishedAt: scans.finishedAt, commitSha: scans.commitSha }).from(scans).where(and(eq(scans.checklistId, checklist.id), isBaseline())).orderBy(desc(scans.finishedAt)).limit(1) : []
  return {
    checklistId: checklist?.id ?? null, defaultBranch: repo.defaultBranch, defaultTokenBudget: settings.defaultTokenBudget, workerCount: settings.workerCount,
    models, ready: notReadyReason === null, notReadyReason, total: rules.length, scannable: rules.filter((r) => r.scannable).length, rules, lastCompleted: last ?? null,
  }
}

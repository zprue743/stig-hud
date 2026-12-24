import { branchName, draftFix as realDraftFix, reviewFix as realReviewFix, pullRequestBody, runScan as realRunScan, type FindingCheck, type FixChange, type Model, type ModelRoleName, type Pack, type ScanEvent, type ScanInput, type ScanResult, type Workspace } from '@astra/ai'
import { structuredPatch } from 'diff'
import { patchOf } from './fix-patch'
import { and, arrayContains, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { checklistItems, codeHosts, fixes, repositories, users } from '../db/schema'
import { codeHostFor } from '../codehost'
import { fetchSnapshot } from '../codehost/snapshot'
import { CHANGE_REQUEST_NAME, type CodeHost, type CodeHostKind, type RepoRef } from '../codehost/types'
import { getBoss } from '../jobs/boss'
import { publish } from '../utils/bus'
import { ConflictError, NotFoundError } from '../utils/errors'
import { getRules, getVersion } from './catalog'
import { resolveRole } from './providers'
import { activeChecklist, ALWAYS_EXCLUDED, assertWithinMonthlyLimit, scanDeps, type RoleModel } from './scans'
import { getSettings } from './settings'

export const FIX_QUEUE = 'fix'
export type FixRow = typeof fixes.$inferSelect
/**
 * drafting: the model is writing the change. verifying: the changed code is being re-assessed.
 * verified / verify_failed: drafted, and the re-assessment did or did not confirm it.
 * failed: nothing was drafted. pr_open / merged / closed: handed to the code host. discarded: set aside.
 */
export type FixState = 'drafting' | 'verifying' | 'verified' | 'verify_failed' | 'failed' | 'pr_open' | 'merged' | 'closed' | 'discarded'
/** What the re-check said about one rule: its answer on the changed code, the reason, and what the checklist held before. */
export interface FixVerifyDetail { status: string; was: string; confidence: string; rationale: string; findingDetails: string; citations: { path: string; startLine: number; endLine: number }[]; /** Why an undecided rule was left undecided. */ reason?: string }
export interface FixVerify {
  fixed: string[]; worse: string[]; unconfirmed: string[]
  /** Every rule the re-check read, and the reasoning for each. Absent on fixes checked before these were kept. */
  checked?: string[]; details?: Record<string, FixVerifyDetail>
  /** Whether the reported problem itself is gone, per fixed rule. A rule can still need evidence that no code change supplies. */
  findings?: Record<string, FindingCheck>
}
/**
 * How far the work on a fix has come. queued: waiting for the worker. fetch: getting the code. draft: the model is
 * writing the change. check: the changed code is being re-assessed. open: the request is being opened on the code host.
 */
export interface FixProgress {
  step: 'queued' | 'fetch' | 'draft' | 'check' | 'open'
  startedAt: string
  /** The last thing the model did, in words. */
  doing?: string
  /** Rules the re-check reads, and how many have an answer. */
  planned?: number; answered?: number
}
const begin = (step: FixProgress['step']): FixProgress => ({ step, startedAt: new Date().toISOString() })
/** Rules the re-check could not settle because code does not hold the answer: the model said so, or ASTRA never assesses them. */
export const outsideCode = (v: FixVerify): string[] => v.unconfirmed.filter((g) => (v.details?.[g]?.status === 'undetermined' && v.details[g].reason === 'model') || (!!v.checked && !v.checked.includes(g)))
const answered = (v: FixVerify, as: FindingCheck['addressed']) => Object.entries(v.findings ?? {}).filter(([, f]) => f.addressed === as).map(([g]) => g)
/**
 * Whether the re-check confirmed the fix. A rule left open only for evidence that code cannot hold does not count
 * against a change that removed the reported problem.
 */
export function confirmedBy(v: FixVerify): boolean {
  const outside = outsideCode(v)
  const settled = (g: string) => outside.includes(g) && v.findings?.[g]?.addressed === 'yes'
  return v.unconfirmed.every(settled) && v.worse.length === 0 && answered(v, 'no').length === 0
}
export const WORKING: FixState[] = ['drafting', 'verifying']
const DRAFTED: FixState[] = ['verified', 'verify_failed']
/** A fix with no heartbeat for this long was cut off; nothing is working on it any more. */
export const FIX_STALE_MS = 3 * 60_000

type RepoRow = typeof repositories.$inferSelect
export interface FixSnapshot { commit: string; workspace: Workspace }
/** Seams for tests, and the place the job's collaborators are wired. */
export interface FixDeps {
  enqueue?: (fixId: string) => Promise<void>
  /** The fixes whose turn in the queue has not come yet. */
  waiting?: () => Promise<string[]>
  pack?: (slug: string) => Promise<Pack>
  model?: (db: Db) => Promise<{ model: Model; label: string }>
  verifyModels?: (db: Db) => Promise<Record<ModelRoleName, RoleModel>>
  /** The default branch as it is now, or the given commit when a kept draft is checked again. */
  snapshot?: (db: Db, repo: RepoRow, commit?: string) => Promise<FixSnapshot>
  draft?: typeof realDraftFix
  review?: typeof realReviewFix
  runScan?: (input: ScanInput, onEvent: (e: ScanEvent) => void) => Promise<ScanResult>
  host?: (db: Db, codeHostId: string) => Promise<CodeHost>
}
let deps: FixDeps = {}
export function setFixDeps(d: FixDeps): void {
  deps = d
}

export const repoRef = (repo: RepoRow): RepoRef => ({ codeHostId: repo.codeHostId!, externalId: repo.externalId, fullPath: repo.fullPath, installationId: repo.installationId ?? undefined })

async function defaultSnapshot(db: Db, repo: RepoRow, at?: string): Promise<FixSnapshot> {
  const host = await codeHostFor(db, repo.codeHostId!)
  const commit = at ?? await host.resolveRef(repoRef(repo), repo.defaultBranch)
  const settings = await getSettings(db)
  return { commit, workspace: await fetchSnapshot(host, repoRef(repo), commit, { exclude: [...ALWAYS_EXCLUDED, ...settings.exclusionGlobs] }) }
}

export const fixDeps = () => ({
  enqueue: deps.enqueue ?? (async (fixId: string) => { await getBoss().send(FIX_QUEUE, { fixId }, { expireInSeconds: 2 * 3600, retryLimit: 0 }) }),
  waiting: deps.waiting ?? (async () => (await getBoss().findJobs<{ fixId: string }>(FIX_QUEUE, { queued: true })).map((j) => j.data.fixId)),
  pack: deps.pack ?? scanDeps().pack,
  model: deps.model ?? ((db: Db) => resolveRole(db, 'fix')),
  verifyModels: deps.verifyModels ?? ((db: Db) => scanDeps().models(db, 'standard')),
  snapshot: deps.snapshot ?? defaultSnapshot,
  draft: deps.draft ?? realDraftFix,
  review: deps.review ?? realReviewFix,
  runScan: deps.runScan ?? realRunScan,
  host: deps.host ?? codeHostFor,
})

export async function announceFix(db: Pick<Db, 'execute' | 'select'>, fixId: string): Promise<void> {
  const [r] = await (db as Db).select({ teamId: repositories.teamId, repositoryId: fixes.repositoryId }).from(fixes).innerJoin(repositories, eq(repositories.id, fixes.repositoryId)).where(eq(fixes.id, fixId))
  if (r) await publish(db, { type: 'fix.changed', fixId, repositoryId: r.repositoryId, teamId: r.teamId })
}

async function repositoryOf(db: Db, repositoryId: string): Promise<RepoRow & { hostKind: CodeHostKind | null }> {
  const [r] = await db.select({ repo: repositories, kind: codeHosts.kind }).from(repositories).leftJoin(codeHosts, eq(codeHosts.id, repositories.codeHostId)).where(eq(repositories.id, repositoryId))
  if (!r) throw new NotFoundError()
  return { ...r.repo, hostKind: (r.kind as CodeHostKind | null) ?? null }
}

export interface StartFixRequest { repositoryId: string; groupIds: string[]; guidance?: string }

/**
 * Queues a draft for accepted findings. A fix is drafted only for items a person has set to Open:
 * a proposal nobody accepted is not yet a finding.
 */
export async function startFix(db: Db, req: StartFixRequest, actorId: string | null): Promise<string> {
  const repo = await repositoryOf(db, req.repositoryId)
  if (!repo.codeHostId) throw new ConflictError('This repository is not connected to a code host, so there is no code to change. Connect it under Admin, Code hosts.')
  const checklist = await activeChecklist(db, req.repositoryId)
  if (!checklist) throw new NotFoundError('This repository has no checklist yet.')
  const groupIds = [...new Set(req.groupIds)]
  const items = await db.select({ groupId: checklistItems.groupId, status: checklistItems.status }).from(checklistItems).where(and(eq(checklistItems.checklistId, checklist.id), inArray(checklistItems.groupId, groupIds)))
  const notOpen = groupIds.filter((g) => items.find((i) => i.groupId === g)?.status !== 'open')
  if (notOpen.length) throw new ConflictError(`A fix is drafted only for Open items. Not Open: ${notOpen.join(', ')}.`)
  await assertWithinMonthlyLimit(db, req.repositoryId)
  await fixDeps().model(db) // Refuses now, with the reason, when no model is chosen for drafting fixes.
  const [row] = await db.insert(fixes).values({
    repositoryId: req.repositoryId, groupIds, title: `Fix ${groupIds.join(', ')}`, baseSha: '', guidance: (req.guidance ?? '').trim(), state: 'drafting', progress: begin('queued'), heartbeatAt: new Date(), createdBy: actorId,
  }).returning({ id: fixes.id })
  await fixDeps().enqueue(row!.id)
  await announceFix(db, row!.id)
  return row!.id
}

async function rowOf(db: Db, fixId: string): Promise<FixRow> {
  const [row] = await db.select().from(fixes).where(eq(fixes.id, fixId))
  if (!row) throw new NotFoundError()
  return row
}

/** Throws the draft away and asks for another, with what the person wants done differently. */
export async function redraftFix(db: Db, fixId: string, guidance: string): Promise<void> {
  const row = await rowOf(db, fixId)
  await assertWithinMonthlyLimit(db, row.repositoryId)
  const claimed = await db.update(fixes)
    .set({ state: 'drafting', guidance: guidance.trim(), changes: [], summary: '', verify: null, error: null, progress: begin('queued'), baseSha: '', heartbeatAt: new Date() })
    .where(and(eq(fixes.id, fixId), inArray(fixes.state, [...DRAFTED, 'failed']))).returning({ id: fixes.id })
  if (!claimed.length) throw new ConflictError(row.state === 'drafting' || row.state === 'verifying' ? 'This fix is still being drafted.' : 'This fix is finished and cannot be drafted again. Start a new one from the item.')
  await fixDeps().enqueue(fixId)
  await announceFix(db, fixId)
}

export async function discardFix(db: Db, fixId: string): Promise<void> {
  const row = await rowOf(db, fixId)
  const done = await db.update(fixes).set({ state: 'discarded', progress: null }).where(and(eq(fixes.id, fixId), inArray(fixes.state, [...WORKING, ...DRAFTED, 'failed']))).returning({ id: fixes.id })
  if (!done.length) throw new ConflictError(row.state === 'discarded' ? 'This fix was already discarded.' : 'This fix has been opened on the code host. Close it there.')
  await announceFix(db, fixId)
}

/**
 * Opens the draft as a pull or merge request on a new branch cut from the commit it was drafted on.
 * No checklist item changes: the next scan of the merged commit proposes the new answer.
 */
export async function openFixRequest(db: Db, fixId: string, opts: { evenIfUnconfirmed?: boolean }): Promise<FixView> {
  const row = await rowOf(db, fixId)
  if (row.state === 'verify_failed' && !opts.evenIfUnconfirmed) throw new ConflictError('This fix was not confirmed by the re-assessment. Read the change, then open it anyway if it is right.')
  // Claimed first, so two people pressing the button open one request, not two.
  const claimed = await db.update(fixes).set({ state: 'pr_open', progress: begin('open'), heartbeatAt: new Date() }).where(and(eq(fixes.id, fixId), inArray(fixes.state, DRAFTED))).returning()
  if (!claimed.length) throw new ConflictError(row.state === 'drafting' || row.state === 'verifying' ? 'This fix is still being drafted.' : row.state === 'failed' ? 'Nothing was drafted, so there is nothing to open.' : 'This fix was already opened or discarded.')
  try {
    await announceFix(db, fixId)
    const repo = await repositoryOf(db, row.repositoryId)
    const checklist = await activeChecklist(db, row.repositoryId)
    const version = checklist && await getVersion(db, checklist.benchmarkVersionId)
    const rules = version ? (await getRules(db, version.id)).filter((r) => row.groupIds.includes(r.groupId)) : []
    const changes = row.changes as FixChange[]
    const verify = (row.verify as FixVerify | null) ?? { fixed: [], worse: [], unconfirmed: row.groupIds }
    const branch = branchName(row.groupIds, row.title)
    const host = await fixDeps().host(db, repo.codeHostId!)
    // The record travels with the fix when the repository keeps one, so code and checklist history stay together.
    const record = repo.recordInRepo ? await (await import('./record')).recordChanges(db, host, repoRef(repo), repo.id, row.baseSha) : []
    const opened = await host.openChangeRequest(repoRef(repo), {
      branch, base: repo.defaultBranch, baseSha: row.baseSha, title: row.title, body: pullRequestBody({ summary: row.summary, changes }, rules, { ...verify, cannotTell: outsideCode(verify), addressed: answered(verify, 'yes'), notAddressed: answered(verify, 'no') }, { recordIncluded: record.length > 0 }), draft: true, labels: ['stig'],
      files: [...changes.map((c) => ({ path: c.path, content: c.after, existed: c.before !== null })), ...record],
    })
    await db.update(fixes).set({ state: 'pr_open', branch, prNumber: opened.number, prUrl: opened.url, progress: null }).where(eq(fixes.id, fixId))
  } catch (e) {
    await db.update(fixes).set({ state: row.state, progress: null }).where(eq(fixes.id, fixId))
    await announceFix(db, fixId).catch(() => {})
    throw e
  }
  await announceFix(db, fixId)
  return (await getFix(db, fixId))!
}

/** Asks the code host whether an opened request has merged or closed. */
export async function refreshFixRequest(db: Db, fixId: string): Promise<FixView> {
  const row = await rowOf(db, fixId)
  if (row.state === 'pr_open' && row.prNumber !== null) {
    const repo = await repositoryOf(db, row.repositoryId)
    const cr = await (await fixDeps().host(db, repo.codeHostId!)).getChangeRequest(repoRef(repo), row.prNumber)
    const state: FixState = cr.state === 'merged' ? 'merged' : cr.state === 'closed' ? 'closed' : 'pr_open'
    if (state !== 'pr_open') {
      await db.update(fixes).set({ state }).where(and(eq(fixes.id, fixId), eq(fixes.state, 'pr_open')))
      await announceFix(db, fixId)
    }
  }
  return (await getFix(db, fixId))!
}

export const RECHECK_RESUMED = 'The re-check was interrupted and is running again.'
/**
 * Looks after the fixes whose worker went away (a restart). A draft that was never finished fails. A finished draft whose
 * re-check was cut off is kept: the re-check runs again by itself once, and after a second cut it is left for a person
 * to run. A request that was being opened goes back to being a draft. A fix still waiting for its turn in the queue has no
 * worker to speak for it and was not cut off, so it is kept alive here. Run by every replica; the guarded updates let one win.
 */
export async function failInterruptedFixes(db: Db, now: Date = new Date()): Promise<number> {
  const waiting = await fixDeps().waiting()
  if (waiting.length) await db.update(fixes).set({ heartbeatAt: now }).where(and(inArray(fixes.id, waiting), inArray(fixes.state, WORKING)))
  const stale = sql`coalesce(${fixes.heartbeatAt}, ${fixes.createdAt}) < ${new Date(now.getTime() - FIX_STALE_MS)}`
  const cut = await db.update(fixes).set({ state: 'failed', progress: null, error: 'Drafting was interrupted by a restart. Draft it again.' })
    .where(and(eq(fixes.state, 'drafting'), stale)).returning({ id: fixes.id })
  const resumed = await db.update(fixes).set({ error: RECHECK_RESUMED, progress: begin('queued'), heartbeatAt: now })
    .where(and(eq(fixes.state, 'verifying'), isNull(fixes.error), stale)).returning({ id: fixes.id })
  for (const f of resumed) await fixDeps().enqueue(f.id)
  const left = await db.update(fixes).set({ state: 'verify_failed', progress: null, verify: sql`jsonb_build_object('fixed', '[]'::jsonb, 'worse', '[]'::jsonb, 'unconfirmed', to_jsonb(${fixes.groupIds}))`, error: 'The re-check was interrupted twice and did not finish. The draft is kept. Run the re-check again.' })
    .where(and(eq(fixes.state, 'verifying'), isNotNull(fixes.error), stale)).returning({ id: fixes.id })
  const halfOpened = await db.select({ id: fixes.id, verify: fixes.verify }).from(fixes).where(and(eq(fixes.state, 'pr_open'), isNull(fixes.prNumber), stale))
  const reverted: { id: string }[] = []
  for (const f of halfOpened) {
    const v = f.verify as FixVerify | null
    reverted.push(...await db.update(fixes).set({ state: v && confirmedBy(v) ? 'verified' : 'verify_failed', progress: null })
      .where(and(eq(fixes.id, f.id), eq(fixes.state, 'pr_open'), isNull(fixes.prNumber), stale)).returning({ id: fixes.id }))
  }
  const all = [...cut, ...resumed, ...left, ...reverted]
  for (const f of all) await announceFix(db, f.id)
  return all.length
}

/** Runs the re-check of a kept draft again, without drafting again. */
export async function recheckFix(db: Db, fixId: string): Promise<void> {
  const row = await rowOf(db, fixId)
  await assertWithinMonthlyLimit(db, row.repositoryId)
  const claimed = await db.update(fixes).set({ state: 'verifying', verify: null, error: null, progress: begin('queued'), heartbeatAt: new Date() })
    .where(and(eq(fixes.id, fixId), inArray(fixes.state, [...DRAFTED, 'failed']), sql`jsonb_array_length(${fixes.changes}) > 0`, ne(fixes.baseSha, ''))).returning({ id: fixes.id })
  if (!claimed.length) throw new ConflictError(WORKING.includes(row.state as FixState) ? 'This fix is still being worked on.' : (row.changes as FixChange[]).length === 0 ? 'There is no draft to check. Draft the fix again.' : 'This fix is finished and cannot be checked again.')
  await fixDeps().enqueue(fixId)
  await announceFix(db, fixId)
}

/** One changed file as the review screen draws it: the lines that change with three lines around each place. */
export interface FileDiff { path: string; kind: 'new' | 'deleted' | 'changed'; added: number; removed: number; hunks: { at: number; lines: { sign: '+' | '-' | ' '; text: string }[] }[] }
export function fileDiff(c: FixChange): FileDiff {
  const hunks = structuredPatch(c.path, c.path, c.before ?? '', c.after ?? '', '', '', { context: 3 }).hunks.map((h) => ({
    at: h.newStart || h.oldStart,
    lines: h.lines.filter((l) => !l.startsWith('\\')).map((l) => ({ sign: (l[0] === '+' || l[0] === '-' ? l[0] : ' ') as '+' | '-' | ' ', text: l.slice(1) })),
  }))
  const count = (sign: string) => hunks.reduce((n, h) => n + h.lines.filter((l) => l.sign === sign).length, 0)
  return { path: c.path, kind: c.before === null ? 'new' : c.after === null ? 'deleted' : 'changed', added: count('+'), removed: count('-'), hunks }
}

export interface FixSummary {
  id: string; repositoryId: string; groupIds: string[]; title: string; state: FixState; files: number; prNumber: number | null; prUrl: string | null
  /** "pull request" or "merge request", as the repository's code host calls it. */
  requestName: string
  /** Set while work on the fix is under way. */
  progress: FixProgress | null
  createdAt: Date; updatedAt: Date; createdByName: string | null
}
export interface FixView extends FixSummary {
  summary: string; guidance: string; error: string | null; baseSha: string; branch: string | null; defaultBranch: string; changes: FileDiff[]; verify: FixVerify | null; tokensUsed: number
  /** Whether the connection may write, so a request can be opened from here. */
  canOpen: boolean
  rules: { groupId: string; title: string; severity: string }[]
}

const requestName = (kind: string | null) => CHANGE_REQUEST_NAME[(kind as CodeHostKind) ?? 'github'] ?? CHANGE_REQUEST_NAME.github
const summaryOf = (f: FixRow, kind: string | null, name: string | null): FixSummary => ({
  id: f.id, repositoryId: f.repositoryId, groupIds: f.groupIds, title: f.title, state: f.state as FixState, files: (f.changes as FixChange[]).length, prNumber: f.prNumber, prUrl: f.prUrl,
  requestName: requestName(kind), progress: f.progress as FixProgress | null, createdAt: f.createdAt, updatedAt: f.updatedAt, createdByName: name,
})
const joined = (db: Db) => db.select({ fix: fixes, kind: codeHosts.kind, capabilities: codeHosts.capabilities, name: users.name, defaultBranch: repositories.defaultBranch }).from(fixes)
  .innerJoin(repositories, eq(repositories.id, fixes.repositoryId)).leftJoin(codeHosts, eq(codeHosts.id, repositories.codeHostId)).leftJoin(users, eq(users.id, fixes.createdBy))

/** A repository's fixes, newest first; with a group ID, only those for that rule. */
export async function listFixes(db: Db, repositoryId: string, groupId?: string, limit = 100): Promise<FixSummary[]> {
  const rows = await joined(db).where(and(eq(fixes.repositoryId, repositoryId), groupId ? arrayContains(fixes.groupIds, [groupId]) : undefined)).orderBy(desc(fixes.createdAt)).limit(limit)
  return rows.map((r) => summaryOf(r.fix, r.kind, r.name))
}

/** The fixes of these teams that are being worked on right now: drafted, re-checked, or opened on the code host. */
export async function runningFixes(db: Db, teamIds: string[]): Promise<FixSummary[]> {
  if (!teamIds.length) return []
  const rows = await joined(db).where(and(inArray(repositories.teamId, teamIds), or(inArray(fixes.state, WORKING), and(eq(fixes.state, 'pr_open'), isNull(fixes.prNumber))))).orderBy(desc(fixes.createdAt))
  return rows.map((r) => summaryOf(r.fix, r.kind, r.name))
}

/** What a request is called on the repository's code host, also when it has no fixes yet. */
export async function requestNameOf(db: Db, repositoryId: string): Promise<string> {
  return requestName((await repositoryOf(db, repositoryId)).hostKind)
}

/** The drafted change as a patch for `git apply`, with the name to save it under. */
export async function fixPatch(db: Db, fixId: string): Promise<{ name: string; text: string }> {
  const row = await rowOf(db, fixId)
  return { name: `${branchName(row.groupIds, row.title).replace(/\//g, '-')}.patch`, text: patchOf(row.changes as FixChange[]) }
}

export async function getFix(db: Db, fixId: string): Promise<FixView | null> {
  const [r] = await joined(db).where(eq(fixes.id, fixId))
  if (!r) return null
  const checklist = await activeChecklist(db, r.fix.repositoryId)
  const version = checklist && await getVersion(db, checklist.benchmarkVersionId)
  const rules = version ? (await getRules(db, version.id)).filter((x) => r.fix.groupIds.includes(x.groupId)).map((x) => ({ groupId: x.groupId, title: x.title, severity: x.severity })) : []
  return {
    ...summaryOf(r.fix, r.kind, r.name), summary: r.fix.summary, guidance: r.fix.guidance, error: r.fix.error, baseSha: r.fix.baseSha, branch: r.fix.branch, defaultBranch: r.defaultBranch,
    changes: (r.fix.changes as FixChange[]).map(fileDiff), verify: r.fix.verify as FixVerify | null, tokensUsed: r.fix.tokensUsed, rules,
    canOpen: (r.capabilities as { write?: boolean } | null)?.write === true,
  }
}

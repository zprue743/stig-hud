import { open, seal } from '@astra/ai'
import type { Assessment, ParsedRule } from '@astra/core'
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { checklistItems, codeHosts, fixes, repositories, scans } from '../db/schema'
import { codeHostFor, hostFromRow } from '../codehost'
import type { CodeHost, HostEvent, RepoRef } from '../codehost/types'
import { newWebhookSecret, type WebhookSecrets } from '../codehost/webhooks'
import { appSecret, baseUrl } from '../utils/config'
import { NotFoundError } from '../utils/errors'
import { announceFix, refreshFixRequest } from './fixes'
import { activeChecklist, startScan, type ScanRow, type ScanTrigger } from './scans'

/**
 * What starts a scan without a person: a push, a pull or merge request, the weekly schedule (spec 7.1).
 * Deliveries from a code host arrive here after their secret or signature has been checked.
 */
type HostRow = typeof codeHosts.$inferSelect
type RepoRow = typeof repositories.$inferSelect
export interface TriggerDeps { host?: (db: Db, codeHostId: string) => Promise<CodeHost> }
let deps: TriggerDeps = {}
export function setTriggerDeps(d: TriggerDeps): void {
  deps = d
}
const hostFor = (db: Db, codeHostId: string) => (deps.host ?? codeHostFor)(db, codeHostId)
const refOf = (repo: RepoRow): RepoRef => ({ codeHostId: repo.codeHostId!, externalId: repo.externalId, fullPath: repo.fullPath, installationId: repo.installationId ?? undefined })

/** The marker on ASTRA's summary comment, so later scans edit it instead of adding another. */
export const SCAN_COMMENT = 'astra-scan'
/** The path a GitHub App's deliveries arrive at; the signature says which connection they are for. */
export const APP_WEBHOOK = 'github-app'
export const webhookUrl = (codeHostId: string) => `${baseUrl()}/webhooks/host/${codeHostId}`

function secretsOf(row: HostRow): WebhookSecrets {
  if (row.authKind === 'app') {
    const c = row.credentialsCiphertext ? (JSON.parse(open(row.credentialsCiphertext, appSecret())) as { webhookSecret?: string }) : {}
    return { secret: c.webhookSecret ?? '' }
  }
  if (!row.webhookSecretCiphertext) return { secret: '' }
  return JSON.parse(open(row.webhookSecretCiphertext, appSecret())) as WebhookSecrets
}

/** Where a connection's webhook points and its secret, made the first time it is asked for. Only an admin is shown this. */
export async function webhookDetails(db: Db, codeHostId: string): Promise<{ url: string; secret: string; hasSigningToken: boolean; managedByApp: boolean }> {
  const [row] = await db.select().from(codeHosts).where(eq(codeHosts.id, codeHostId))
  if (!row) throw new NotFoundError()
  if (row.authKind === 'app') return { url: webhookUrl(APP_WEBHOOK), secret: '', hasSigningToken: false, managedByApp: true }
  let secrets = secretsOf(row)
  if (!secrets.secret) {
    secrets = { ...secrets, secret: newWebhookSecret() }
    await db.update(codeHosts).set({ webhookSecretCiphertext: seal(JSON.stringify(secrets), appSecret()) }).where(eq(codeHosts.id, codeHostId))
  }
  return { url: webhookUrl(codeHostId), secret: secrets.secret, hasSigningToken: !!secrets.signingToken, managedByApp: false }
}

/** Saves, or with an empty value removes, the signing token GitLab shows for the webhook. */
export async function setSigningToken(db: Db, codeHostId: string, token: string): Promise<void> {
  const { secret } = await webhookDetails(db, codeHostId)
  const secrets: WebhookSecrets = token.trim() ? { secret, signingToken: token.trim() } : { secret }
  await db.update(codeHosts).set({ webhookSecretCiphertext: seal(JSON.stringify(secrets), appSecret()) }).where(eq(codeHosts.id, codeHostId))
}

/** Asks the host to send this repository's events here. `manual` when an admin has to add the webhook by hand. */
export async function registerWebhook(db: Db, repositoryId: string): Promise<'created' | 'exists' | 'manual' | 'not_connected'> {
  const [repo] = await db.select().from(repositories).where(eq(repositories.id, repositoryId))
  if (!repo?.codeHostId) return 'not_connected'
  const details = await webhookDetails(db, repo.codeHostId)
  try {
    return await (await hostFor(db, repo.codeHostId)).ensureWebhook(refOf(repo), details.url, details.secret)
  } catch {
    return 'manual' // The host could not be reached now. The scheduled check covers the repository meanwhile.
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/**
 * Checks a delivery and acts on it. False when it could not be verified: the caller answers 401 and
 * says nothing more, whether the connection is unknown or the secret was wrong.
 */
export async function receiveWebhook(db: Db, target: string, headers: Headers, body: Uint8Array, now: Date = new Date()): Promise<boolean> {
  const rows = target === APP_WEBHOOK
    ? await db.select().from(codeHosts).where(and(eq(codeHosts.kind, 'github'), eq(codeHosts.authKind, 'app')))
    : UUID.test(target) ? await db.select().from(codeHosts).where(eq(codeHosts.id, target)) : []
  for (const row of rows) {
    if (target !== APP_WEBHOOK && row.authKind === 'app') continue
    let delivery
    try {
      delivery = hostFromRow(row).parseWebhook(headers, body, secretsOf(row), now)
    } catch {
      delivery = null
    }
    if (!delivery) continue
    if (row.webhookMode !== 'webhook') await db.update(codeHosts).set({ webhookMode: 'webhook' }).where(eq(codeHosts.id, row.id))
    if (delivery.type !== 'ignored') await handleHostEvent(db, row.id, delivery)
    return true
  }
  return false
}

/** Starts a scan nobody asked for by hand. A scan that cannot start (no model chosen, the monthly limit) is logged, never thrown. */
async function trigger(db: Db, repo: RepoRow, req: { ref: string; scope: 'full' | 'changed'; trigger: ScanTrigger; changeRequestNumber?: number }): Promise<boolean> {
  if (!(await activeChecklist(db, repo.id))) return false
  // A scan of the same kind that has not started yet is moved to the newer commit rather than joined by another.
  const waiting = await db.update(scans).set({ ref: req.ref })
    .where(and(eq(scans.repositoryId, repo.id), eq(scans.state, 'queued'), eq(scans.trigger, req.trigger), req.changeRequestNumber === undefined ? sql`true` : eq(scans.changeRequestNumber, req.changeRequestNumber)))
    .returning({ id: scans.id })
  if (waiting.length) return false
  try {
    await startScan(db, { repositoryId: repo.id, ref: req.ref, scope: req.scope, depth: 'standard', trigger: req.trigger, changeRequestNumber: req.changeRequestNumber }, null)
    return true
  } catch (e) {
    console.warn(`[scan] ${repo.fullPath}: a ${req.trigger} scan was not started: ${e instanceof Error ? e.message : String(e)}`)
    return false
  }
}

/** A new head of the default branch, from a webhook or the scheduled check. True when it queued a scan. */
async function sawHead(db: Db, repo: RepoRow, sha: string): Promise<boolean> {
  // Guarded, so the same head reported twice (a repeated delivery, two replicas) counts once.
  const fresh = await db.update(repositories).set({ lastSeenHead: sha }).where(and(eq(repositories.id, repo.id), sql`${repositories.lastSeenHead} is distinct from ${sha}`)).returning({ id: repositories.id })
  if (!fresh.length || !repo.scanOnPush) return false
  return trigger(db, repo, { ref: sha, scope: 'changed', trigger: 'push' })
}

export async function handleHostEvent(db: Db, codeHostId: string, event: HostEvent): Promise<void> {
  const repos = await db.select().from(repositories).where(and(eq(repositories.codeHostId, codeHostId), eq(repositories.externalId, event.externalId)))
  for (const repo of repos) {
    if (event.type === 'push') {
      if (event.ref === repo.defaultBranch) await sawHead(db, repo, event.sha)
      continue
    }
    const ours = await db.select({ id: fixes.id }).from(fixes).where(and(eq(fixes.repositoryId, repo.id), eq(fixes.prNumber, event.number)))
    if (event.action === 'merged' || event.action === 'closed') {
      const done = await db.update(fixes).set({ state: event.action }).where(and(eq(fixes.repositoryId, repo.id), eq(fixes.prNumber, event.number), eq(fixes.state, 'pr_open'))).returning({ id: fixes.id })
      for (const f of done) await announceFix(db, f.id)
      continue
    }
    // A fix ASTRA drafted was already re-assessed before it was opened.
    if (repo.scanOnPr && !ours.length) await trigger(db, repo, { ref: event.sha, scope: 'changed', trigger: 'pull_request', changeRequestNumber: event.number })
  }
}

/**
 * For connections whose webhooks do not arrive (a host with no route to ASTRA): asks each repository
 * that scans on push for the head of its default branch and treats a new one like a push.
 * Returns how many scans were queued.
 */
export async function checkBranches(db: Db): Promise<number> {
  const rows = await db.select({ repo: repositories }).from(repositories).innerJoin(codeHosts, eq(codeHosts.id, repositories.codeHostId))
    .where(and(eq(codeHosts.webhookMode, 'scheduled_check'), eq(repositories.scanOnPush, true), isNotNull(repositories.codeHostId)))
  let queued = 0
  for (const { repo } of rows) {
    try {
      const head = await (await hostFor(db, repo.codeHostId!)).resolveRef(refOf(repo), repo.defaultBranch)
      if (await sawHead(db, repo, head)) queued++
    } catch (e) {
      console.warn(`[scan] ${repo.fullPath}: the branch check failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return queued
}

/** On the same connections: asks whether the requests opened for fixes have merged or closed. Returns how many had. */
export async function checkFixRequests(db: Db): Promise<number> {
  const rows = await db.select({ id: fixes.id }).from(fixes).innerJoin(repositories, eq(repositories.id, fixes.repositoryId)).innerJoin(codeHosts, eq(codeHosts.id, repositories.codeHostId))
    .where(and(eq(codeHosts.webhookMode, 'scheduled_check'), eq(fixes.state, 'pr_open'), isNotNull(fixes.prNumber)))
  let settled = 0
  for (const f of rows) {
    try {
      if ((await refreshFixRequest(db, f.id)).state !== 'pr_open') settled++
    } catch (e) {
      console.warn(`[fix] ${f.id}: its request could not be checked: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return settled
}

/** Queues the weekly full scan for the repositories that ask for one. */
export async function weeklyScans(db: Db): Promise<number> {
  const rows = await db.select().from(repositories).where(and(eq(repositories.weeklyScan, true), isNotNull(repositories.codeHostId)))
  let queued = 0
  for (const repo of rows) if (await trigger(db, repo, { ref: repo.defaultBranch, scope: 'full', trigger: 'weekly' })) queued++
  return queued
}

const CAT: Record<string, string> = { high: 'CAT I', medium: 'CAT II', low: 'CAT III' }
/** A comment longer than this is hard to read and can pass a host's size limit. */
const COMMENT_RULES = 50

/** The summary comment of a pull request scan: the rules that are not Open today and would be if this merged. */
export function scanComment(commit: string, wouldOpen: { rule: Pick<ParsedRule, 'groupId' | 'severity' | 'title'>; assessment: Assessment }[], requestName: string): string {
  const lines = [`**ASTRA scan of \`${commit.slice(0, 7)}\`**`, '']
  if (wouldOpen.length === 0) lines.push(`No rule would become Open if this ${requestName} merged.`)
  else {
    lines.push(`${wouldOpen.length} ${wouldOpen.length === 1 ? 'rule' : 'rules'} would become Open if this ${requestName} merged:`, '')
    const rank = { high: 0, medium: 1, low: 2 } as Record<string, number>
    const sorted = [...wouldOpen].sort((a, b) => (rank[a.rule.severity] ?? 3) - (rank[b.rule.severity] ?? 3))
    for (const w of sorted.slice(0, COMMENT_RULES)) {
      const where = w.assessment.citations[0] ? ` (\`${w.assessment.citations[0].path}\` line ${w.assessment.citations[0].startLine})` : ''
      lines.push(`- **${w.rule.groupId}** (${CAT[w.rule.severity] ?? w.rule.severity}): ${w.rule.title}${where}`)
    }
    if (sorted.length > COMMENT_RULES) lines.push('', `...and ${sorted.length - COMMENT_RULES} more. The full list is in ASTRA.`)
  }
  lines.push('', '_A preview from an AI model reading the changed code. It changes nothing in the checklist; the scan after the merge proposes answers for a reviewer._')
  return lines.join('\n')
}

/** Writes or updates the one summary comment for a finished pull request scan. A host that refuses the comment does not fail the scan. */
export async function commentOnChangeRequest(db: Db, scan: ScanRow, commit: string, assessments: Assessment[], rules: ParsedRule[]): Promise<void> {
  if (scan.changeRequestNumber === null) return
  const [row] = await db.select({ repo: repositories, kind: codeHosts.kind }).from(repositories).innerJoin(codeHosts, eq(codeHosts.id, repositories.codeHostId)).where(eq(repositories.id, scan.repositoryId))
  if (!row) return
  const opened = assessments.filter((a) => a.status === 'open')
  const items = opened.length ? await db.select({ groupId: checklistItems.groupId, status: checklistItems.status }).from(checklistItems).where(and(eq(checklistItems.checklistId, scan.checklistId), inArray(checklistItems.groupId, opened.map((a) => a.groupId)))) : []
  const openToday = new Set(items.filter((i) => i.status === 'open').map((i) => i.groupId))
  const byId = new Map(rules.map((r) => [r.groupId, r]))
  const wouldOpen = opened.filter((a) => !openToday.has(a.groupId) && byId.has(a.groupId)).map((a) => ({ rule: byId.get(a.groupId)!, assessment: a }))
  try {
    await (await hostFor(db, row.repo.codeHostId!)).upsertComment(refOf(row.repo), scan.changeRequestNumber, SCAN_COMMENT, scanComment(commit, wouldOpen, row.kind === 'gitlab' ? 'merge request' : 'pull request'))
  } catch (e) {
    console.warn(`[scan] ${row.repo.fullPath}: the summary comment was not written: ${e instanceof Error ? e.message : String(e)}`)
  }
}

export interface RepositorySettings {
  scanOnPush: boolean; scanOnPr: boolean; weeklyScan: boolean; recordInRepo: boolean
  connected: boolean
  /** "pull request" or "merge request". */
  requestName: string
  /** How new commits reach ASTRA for this repository's connection. */
  updates: 'webhook' | 'scheduled_check' | null
}
export async function repositorySettings(db: Db, repositoryId: string): Promise<RepositorySettings> {
  const [r] = await db.select({ repo: repositories, kind: codeHosts.kind, mode: codeHosts.webhookMode }).from(repositories).leftJoin(codeHosts, eq(codeHosts.id, repositories.codeHostId)).where(eq(repositories.id, repositoryId))
  if (!r) throw new NotFoundError()
  return {
    scanOnPush: r.repo.scanOnPush, scanOnPr: r.repo.scanOnPr, weeklyScan: r.repo.weeklyScan, recordInRepo: r.repo.recordInRepo, connected: !!r.repo.codeHostId,
    requestName: r.kind === 'gitlab' ? 'merge request' : 'pull request', updates: r.repo.codeHostId ? (r.mode as 'webhook' | 'scheduled_check') : null,
  }
}

/**
 * Saves the triggers. When one that listens to the host is on, the host is asked for a webhook;
 * `manual` means an admin has to add it, and the 15 minute check finds pushes until then.
 */
export async function saveRepositorySettings(db: Db, repositoryId: string, input: Pick<RepositorySettings, 'scanOnPush' | 'scanOnPr' | 'weeklyScan' | 'recordInRepo'>): Promise<RepositorySettings & { webhook: 'created' | 'exists' | 'manual' | 'not_connected' | 'not_needed' }> {
  await db.update(repositories).set({ scanOnPush: input.scanOnPush, scanOnPr: input.scanOnPr, weeklyScan: input.weeklyScan, recordInRepo: input.recordInRepo }).where(eq(repositories.id, repositoryId))
  const webhook = input.scanOnPush || input.scanOnPr ? await registerWebhook(db, repositoryId) : 'not_needed'
  return { ...(await repositorySettings(db, repositoryId)), webhook }
}

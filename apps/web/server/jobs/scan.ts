import { FACTS, scrub, type Fact, type FactValue, type ScanEvent } from '@astra/ai'
import { and, eq, isNotNull, ne, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { checklistItems, checklists, scanEvents, scans } from '../db/schema'
import { getRules, getVersion } from '../repos/catalog'
import { applyScanProfile, getProfile } from '../repos/profiles'
import { reportModelFailure } from '../repos/providers'
import { announceScan, HEARTBEAT_EVERY_MS, lastCompletedCommit, recordResults, resolveScope, savedAnswers, scanDeps, trackRunning, untrackRunning, type RoleModel } from '../repos/scans'
import { getSettings } from '../repos/settings'
import { commentOnChangeRequest } from '../repos/triggers'
import { NotFoundError } from '../utils/errors'

/** How often, at most, the pages watching a scan are told that something happened. */
const ANNOUNCE_EVERY_MS = 500

/**
 * One heartbeat of a running scan: says it is alive, and notices when the scan is no longer `running`
 * in the database, which is how a Stop handled by another replica reaches the process doing the work.
 */
export async function beat(db: Db, scanId: string, controller: AbortController): Promise<void> {
  const alive = await db.update(scans).set({ heartbeatAt: new Date() }).where(and(eq(scans.id, scanId), eq(scans.state, 'running'))).returning({ id: scans.id })
  if (!alive.length) controller.abort()
}

/**
 * Runs one queued scan from start to finish: fetch the commit, run the pipeline, keep its events,
 * turn its results into proposals. Every outcome, failure included, ends with the scan in a final
 * state and the fetched files removed.
 */
export async function runScanJob(db: Db, scanId: string): Promise<void> {
  const [scan] = await db.update(scans).set({ state: 'running', phase: null, error: null, heartbeatAt: new Date(), updatedAt: new Date() }).where(and(eq(scans.id, scanId), eq(scans.state, 'queued'))).returning()
  if (!scan) return // Finished, stopped, or picked up by another worker.
  // What the run before a cut had used is still spent: it counts toward this scan's budget and the team's month.
  const before = scan.tokensUsed
  const d = scanDeps()
  const controller = new AbortController()
  trackRunning(scanId, controller)
  // Tells other replicas this scan is alive, so none of them takes it for one cut off by a restart.
  const heartbeat = setInterval(() => { void beat(db, scanId, controller).catch(() => {}) }, HEARTBEAT_EVERY_MS)
  heartbeat.unref()
  await announceScan(db, scan, 'scan.progress')

  // Events arrive from several workers at once; they are written one at a time so `seq` is their order.
  // A scan that was cut off keeps the answers it had; new events are numbered after them.
  const kept = scan.interruptions > 0 ? await savedAnswers(db, scanId) : []
  let seq = scan.interruptions > 0 ? ((await db.select({ last: sql<number>`coalesce(max(${scanEvents.seq}), 0)::int` }).from(scanEvents).where(eq(scanEvents.scanId, scanId)))[0]?.last ?? 0) : 0
  let writes: Promise<unknown> = Promise.resolve()
  let lastAnnounced = 0
  const write = (worker: string, kind: string, payload: Record<string, unknown>, update?: Partial<typeof scans.$inferInsert>) => {
    writes = writes.then(async () => {
      await db.insert(scanEvents).values({ scanId, seq: ++seq, worker, kind, payload })
      if (update) await db.update(scans).set({ ...update, updatedAt: new Date() }).where(eq(scans.id, scanId))
      if (update || Date.now() - lastAnnounced >= ANNOUNCE_EVERY_MS) {
        lastAnnounced = Date.now()
        await announceScan(db, scan, 'scan.progress')
      }
    }).catch((e: unknown) => console.error('[scan]', scanId, 'could not save an event:', e instanceof Error ? e.message : e))
  }
  const onEvent = (e: ScanEvent) => {
    if (e.kind === 'phase') write('', 'phase', { phase: e.phase }, { phase: e.phase })
    else if (e.kind === 'worker') write(e.worker, e.event.kind, { name: e.event.name ?? null, summary: e.event.summary })
    else if (e.kind === 'answer') write('', 'answer', { groupId: e.assessment.groupId, status: e.assessment.status, confidence: e.assessment.confidence, assessment: e.assessment })
    else if (e.kind === 'assessment') write('', 'assessment', { groupId: e.assessment.groupId, status: e.assessment.status, confidence: e.assessment.confidence, dropped: e.dropped })
    else write('', 'counters', { ...e.counters }, { counters: e.counters, tokensUsed: before + e.counters.tokens })
  }

  let workspace: { dispose(): Promise<void> } | undefined
  try {
    const version = await getVersion(db, (await checklistVersion(db, scan.checklistId)))
    if (!version) throw new NotFoundError('The checklist of this scan no longer exists.')
    const [rules, pack, saved, settings, models] = await Promise.all([getRules(db, version.id), d.pack(version.slug), getProfile(db, scan.repositoryId), getSettings(db), d.models(db, scan.depth as 'standard' | 'deep')])
    const since = (scan.scope as { kind: string }).kind === 'changed' ? await lastCompletedCommit(db, scan) : null
    const snap = await d.snapshot(db, scan, since)
    workspace = snap.workspace
    await db.update(scans).set({ commitSha: snap.commit }).where(eq(scans.id, scanId))

    // An earlier scan that finished on this very commit has already described the system from the same code.
    const described = await db.select({ id: scans.id }).from(scans)
      .where(and(eq(scans.repositoryId, scan.repositoryId), eq(scans.commitSha, snap.commit), ne(scans.id, scanId), isNotNull(scans.profileSnapshot), isNotNull(scans.finishedAt))).limit(1)
    const raised = await db.select({ groupId: checklistItems.groupId }).from(checklistItems).where(and(eq(checklistItems.checklistId, scan.checklistId), eq(checklistItems.severityOverride, 'high')))

    const result = await d.runScan({
      workspace: snap.workspace, rules, pack,
      profile: { facts: Object.fromEntries(FACTS.map((f) => [f, saved.facts[f].value])) as Record<Fact, FactValue>, locked: FACTS.filter((f: Fact) => saved.facts[f].locked), notes: saved.notes },
      scope: await resolveScope(db, scan, snap.changedPaths), depth: scan.depth as 'standard' | 'deep',
      models: { profile: models.profile.model, assess: models.assess.model, verify: models.verify.model },
      budget: { limit: Math.max(scan.tokenBudget - before, 0), used: 0 }, workerCount: settings.workerCount, signal: controller.signal, treatAsCatI: raised.map((r) => r.groupId),
      // Answers are tied to the code they were read from: a restart that lands on another commit asks again.
      answered: scan.commitSha === snap.commit ? kept : [],
      profileCurrent: described.length > 0,
    }, onEvent)
    await writes

    // A scan of a pull or merge request reads code that is not merged: it proposes nothing and leaves a comment instead.
    const preview = scan.trigger === 'pull_request'
    const recorded = preview ? { proposals: 0, reconfirmed: 0, manualReview: 0 } : await recordResults(db, scanId, result, snap.commit, { pack, compare: (from, to) => d.compare(db, scan, from, to) })
    if (preview) await commentOnChangeRequest(db, scan, snap.commit, result.assessments, rules)
    else await applyScanProfile(db, scan.repositoryId, result.profileFacts, result.profileNotes)
    for (const f of result.modelFailures) {
      const m: RoleModel = models[f.role]
      if (m.providerConfigId && m.modelId) await reportModelFailure(db, m.providerConfigId, m.modelId, Object.assign(new Error(f.error), { statusCode: f.status }))
    }
    const state = controller.signal.aborted ? 'stopped' : result.state
    write('', 'finished', { state, ...recorded, undetermined: result.undetermined, reasons: result.reasons, modelFailures: result.modelFailures.map((f) => ({ role: f.role, error: f.error })) })
    await writes
    await db.update(scans).set({
      state, phase: 'record', tokensUsed: before + result.tokens, finishedAt: new Date(), updatedAt: new Date(),
      profileSnapshot: { facts: result.profileFacts, notes: result.profileNotes || saved.notes },
      error: result.modelFailures.length && result.undetermined.length ? `The AI provider failed during the scan: ${result.modelFailures[0]!.error}` : null,
    }).where(eq(scans.id, scanId))
  } catch (err) {
    await writes
    const message = scrub(err instanceof Error ? err.message : String(err))
    console.error('[scan]', scanId, 'failed:', message)
    await db.update(scans).set({ state: controller.signal.aborted ? 'stopped' : 'failed', error: controller.signal.aborted ? null : message, finishedAt: new Date(), updatedAt: new Date() }).where(eq(scans.id, scanId))
  } finally {
    clearInterval(heartbeat)
    untrackRunning(scanId)
    await workspace?.dispose().catch(() => {})
    await announceScan(db, scan, 'scan.finished').catch(() => {})
  }
}

async function checklistVersion(db: Db, checklistId: string): Promise<string> {
  const [c] = await db.select({ versionId: checklists.benchmarkVersionId }).from(checklists).where(eq(checklists.id, checklistId))
  if (!c) throw new NotFoundError('The checklist of this scan no longer exists.')
  return c.versionId
}

import { FACTS, FixEmptyError, scannable, overlayFor, scrub, undecided, type AgentEvent, type Fact, type FactValue, type FixChange } from '@astra/ai'
import { and, eq, inArray } from 'drizzle-orm'
import type { Db } from '../db/client'
import { checklistItems, evidence, fixes, repositories } from '../db/schema'
import { getRules, getVersion } from '../repos/catalog'
import { patchOf } from '../repos/fix-patch'
import { announceFix, confirmedBy, fixDeps, WORKING, type FixProgress, type FixVerify } from '../repos/fixes'
import { getProfile } from '../repos/profiles'
import { activeChecklist, HEARTBEAT_EVERY_MS } from '../repos/scans'
import { getSettings } from '../repos/settings'
import { NotFoundError } from '../utils/errors'

/** One heartbeat of a fix being worked on. Aborts the work when the fix is no longer wanted (discarded, possibly by another replica). */
export async function beatFix(db: Db, fixId: string, controller: AbortController, tokensUsed?: number): Promise<void> {
  const alive = await db.update(fixes).set({ heartbeatAt: new Date(), ...(tokensUsed === undefined ? {} : { tokensUsed }) }).where(and(eq(fixes.id, fixId), inArray(fixes.state, WORKING))).returning({ id: fixes.id })
  if (!alive.length) controller.abort()
}

/** What a model's step means to a person watching, or null for a step that says nothing new. Only the file's path is taken from it. */
export function describeStep(e: AgentEvent): string | null {
  if (e.kind === 'retry') return 'The AI provider failed, trying again'
  if (e.kind !== 'tool_call') return null
  const path = /"path":"((?:[^"\\]|\\.)+)"/.exec(e.summary)?.[1]
  switch (e.name) {
    case 'read_file': return `Reading ${path ?? 'a file'}`
    case 'write_file': return `Changing ${path ?? 'a file'}`
    case 'delete_file': return `Removing ${path ?? 'a file'}`
    case 'search_code': return 'Searching the code'
    case 'list_files': return 'Listing files'
    case 'get_rule': return 'Reading the rule'
    case 'submit_fix': return 'Finishing the draft'
    case 'record_assessment': return 'Recording an answer'
    default: return null
  }
}

/** How often, at most, the pages watching a fix are told that something happened. */
const REPORT_EVERY_MS = 1000

/** Keeps a fix's progress in the database while it is worked on. A new step is written at once, smaller news at most once a second. */
function reporter(db: Db, fixId: string, first: FixProgress) {
  let now = first
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastAt = 0
  let stopped = false
  let writes: Promise<unknown> = Promise.resolve()
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    lastAt = Date.now()
    const progress = now
    writes = writes.then(async () => {
      const live = await db.update(fixes).set({ progress }).where(and(eq(fixes.id, fixId), inArray(fixes.state, WORKING))).returning({ id: fixes.id })
      if (live.length) await announceFix(db, fixId)
    }).catch((e: unknown) => console.error('[fix]', fixId, 'could not save its progress:', e instanceof Error ? e.message : e))
    return writes
  }
  return {
    step: (step: FixProgress['step'], more: Partial<FixProgress> = {}) => { now = { step, startedAt: now.startedAt, ...more }; return flush() },
    note: (more: Partial<FixProgress>) => {
      if (stopped) return
      now = { ...now, ...more }
      timer ??= setTimeout(() => { void flush() }, Math.max(0, lastAt + REPORT_EVERY_MS - Date.now()))
    },
    /** Call before the fix's outcome is saved, so nothing is written after it. */
    stop: async () => { stopped = true; clearTimeout(timer); await writes },
  }
}

/**
 * Drafts one queued fix and re-assesses the changed code: fetch the default branch, let the fix model
 * change a copy, then assess the fixed rules, and every rule whose evidence cites a changed file,
 * against that copy. Nothing is written to the code host, no code is run, and the checklist is not
 * touched: the result is a draft for a person to read.
 */
export async function runFixJob(db: Db, fixId: string): Promise<void> {
  const [fix] = await db.update(fixes).set({ heartbeatAt: new Date() }).where(and(eq(fixes.id, fixId), inArray(fixes.state, WORKING))).returning()
  if (!fix) return // Discarded, or already done.
  // A fix that arrives already drafted has only its re-check left: after a restart, or when a person asks for it again.
  const kept = fix.state === 'verifying' ? fix.changes as FixChange[] : null
  const d = fixDeps()
  const controller = new AbortController()
  // What earlier runs of this fix used stays counted. Each run gets a budget of its own.
  const before = fix.tokensUsed
  let spent = 0
  /** The model work going on now, so what it has used is counted even when it never finishes. */
  let current: { limit: number; used: number } | null = null
  const total = () => before + spent + (current?.used ?? 0)
  const heartbeat = setInterval(() => { void beatFix(db, fixId, controller, total()).catch(() => {}) }, HEARTBEAT_EVERY_MS)
  heartbeat.unref()
  // Every write of the job is guarded, so a fix discarded meanwhile stays discarded.
  const save = (values: Partial<typeof fixes.$inferInsert>) => db.update(fixes).set(values).where(and(eq(fixes.id, fixId), inArray(fixes.state, WORKING)))
  const report = reporter(db, fixId, { step: 'fetch', startedAt: (fix.progress as FixProgress | null)?.startedAt ?? new Date().toISOString() })
  await report.step('fetch')
  let workspace: { dispose(): Promise<void> } | undefined
  let drafted = !!kept
  try {
    const [repo] = await db.select().from(repositories).where(eq(repositories.id, fix.repositoryId))
    const checklist = repo && await activeChecklist(db, repo.id)
    const version = checklist && await getVersion(db, checklist.benchmarkVersionId)
    if (!repo || !checklist || !version) throw new NotFoundError('The checklist of this fix no longer exists.')
    const [rules, pack, settings, model, saved] = await Promise.all([getRules(db, version.id), d.pack(version.slug), getSettings(db), d.model(db), getProfile(db, repo.id)])
    const items = await db.select().from(checklistItems).where(eq(checklistItems.checklistId, checklist.id))
    const cited = await db.select({ itemId: evidence.checklistItemId, path: evidence.path, startLine: evidence.startLine, endLine: evidence.endLine, quote: evidence.quote })
      .from(evidence).innerJoin(checklistItems, eq(checklistItems.id, evidence.checklistItemId)).where(and(eq(checklistItems.checklistId, checklist.id), eq(evidence.kind, 'code')))
    const byGroup = new Map(items.map((i) => [i.groupId, i]))

    const findings = fix.groupIds.map((groupId) => {
      const item = byGroup.get(groupId)
      return {
        groupId, findingDetails: item?.findingDetails ?? '',
        citations: cited.filter((c) => c.itemId === item?.id && c.path).map((c) => ({ path: c.path!, startLine: c.startLine ?? 1, endLine: c.endLine ?? c.startLine ?? 1, quote: c.quote ?? '' })),
      }
    })

    const snap = await d.snapshot(db, repo, kept ? fix.baseSha : undefined)
    workspace = snap.workspace
    let changes: FixChange[]
    if (kept) {
      // The same commit with the kept draft laid over it.
      for (const c of kept) {
        if (c.after === null) snap.workspace.remove(c.path)
        else snap.workspace.write(c.path, c.after)
      }
      changes = kept
    } else {
      await save({ baseSha: snap.commit })
      const budget = current = { limit: settings.defaultTokenBudget, used: 0 }
      const skill = pack.skills.get('stig-fix')
      if (!skill) throw new Error('This benchmark has no instructions for drafting fixes.')
      await report.step('draft')
      const draft = await d.draft({
        workspace: snap.workspace, rules: rules.filter((r) => fix.groupIds.includes(r.groupId)), findings, guidance: fix.guidance || undefined, skill, model: model.model, budget, profile: saved.notes || undefined, signal: controller.signal,
        onEvent: (e) => { const doing = describeStep(e); if (doing) report.note({ doing }) },
      })
      spent += draft.tokens
      current = null
      changes = draft.changes
      await save({ state: 'verifying', title: draft.title, summary: draft.summary, changes: draft.changes, tokensUsed: total() })
      drafted = true
    }
    await report.step('check', { doing: 'Asking whether the reported problem is gone' })

    // Re-assess on the changed copy: the fixed rules, and any other rule that rests on a file the fix touched.
    const changed = new Set(changes.map((c) => c.path))
    const itemGroup = new Map(items.map((i) => [i.id, i.groupId]))
    // Only a rule that passes today can be made worse by the change, so only those are read again.
    const resting = [...new Set(cited.filter((c) => c.path && changed.has(c.path)).map((c) => itemGroup.get(c.itemId!)!))].filter((g) => byGroup.get(g)?.status === 'not_a_finding')
    const assessable = new Set(rules.filter((r) => scannable(overlayFor(r, pack))).map((r) => r.groupId))
    const groupIds = [...new Set([...fix.groupIds, ...resting])].filter((g) => assessable.has(g))
    const verify: FixVerify = { fixed: [], worse: [], unconfirmed: fix.groupIds.filter((g) => !assessable.has(g)), checked: groupIds, details: {} }
    const models = await d.verifyModels(db)
    // First the question the fix was drafted for: is the reported problem gone? The rule as a whole can ask for more than code holds.
    const review = current = { limit: Math.max(settings.defaultTokenBudget - spent, 0), used: 0 }
    verify.findings = await d.review({ model: models.verify.model, budget: review, rules: rules.filter((r) => fix.groupIds.includes(r.groupId)), findings, patch: patchOf(changes, 20), signal: controller.signal })
    spent += review.used
    current = null
    if (groupIds.length) {
      await save({ verify: { fixed: [], worse: [], unconfirmed: [], checked: groupIds } })
      await report.step('check', { planned: groupIds.length, answered: 0 })
      const budget = current = { limit: Math.max(settings.defaultTokenBudget - spent, 0), used: 0 }
      const result = await d.runScan({
        workspace: snap.workspace, rules, pack,
        profile: { facts: Object.fromEntries(FACTS.map((f) => [f, saved.facts[f].value])) as Record<Fact, FactValue>, locked: [...FACTS], notes: saved.notes },
        scope: { kind: 'rules', groupIds }, depth: 'standard',
        models: { profile: models.profile.model, assess: models.assess.model, verify: models.verify.model },
        budget, workerCount: settings.workerCount, signal: controller.signal, treatAsCatI: [],
      }, (e) => {
        if (e.kind === 'counters') report.note({ answered: Math.min(groupIds.length, e.counters.answered ?? e.counters.assessed) })
        else if (e.kind === 'worker') { const doing = describeStep(e.event); if (doing) report.note({ doing }) }
      })
      spent += result.tokens
      current = null
      const said = new Map(result.assessments.map((a) => [a.groupId, a]))
      for (const g of result.undetermined) if (!said.has(g)) said.set(g, undecided(g, result.reasons[g] ?? ''))
      const answer = (g: string) => said.get(g)?.status
      for (const g of fix.groupIds) if (assessable.has(g)) (answer(g) === 'not_a_finding' || answer(g) === 'not_applicable' ? verify.fixed : verify.unconfirmed).push(g)
      for (const g of resting) if (!fix.groupIds.includes(g) && answer(g) === 'open') verify.worse.push(g)
      // The reasoning is kept for the rules a reader will ask about: the fixed ones, and any that came back worse.
      for (const g of [...fix.groupIds, ...verify.worse]) {
        const a = said.get(g)
        if (a) verify.details![g] = { status: a.status, was: byGroup.get(g)?.status ?? 'not_reviewed', confidence: a.confidence, rationale: a.rationale, findingDetails: a.findingDetails, citations: a.citations.map((c) => ({ path: c.path, startLine: c.startLine, endLine: c.endLine })), ...(a.status === 'undetermined' ? { reason: result.reasons[g] ?? 'model' } : {}) }
      }
    }
    await report.stop()
    await save({ progress: null, state: controller.signal.aborted ? 'failed' : confirmedBy(verify) ? 'verified' : 'verify_failed', verify, tokensUsed: total(), error: controller.signal.aborted ? 'Drafting was stopped.' : null })
  } catch (err) {
    const message = err instanceof FixEmptyError ? err.message : scrub(err instanceof Error ? err.message : String(err))
    if (!(err instanceof FixEmptyError)) console.error('[fix]', fixId, 'failed:', message)
    await report.stop()
    // A draft that exists is kept when only its re-check went wrong.
    if (drafted) await save({ progress: null, state: 'verify_failed', verify: { fixed: [], worse: [], unconfirmed: fix.groupIds }, error: `The re-check did not finish: ${message}`, tokensUsed: total() })
    else await save({ progress: null, state: 'failed', error: message, tokensUsed: total() })
  } finally {
    clearInterval(heartbeat)
    await workspace?.dispose().catch(() => {})
    await announceFix(db, fixId).catch(() => {})
  }
}

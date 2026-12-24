import type { Assessment, ParsedRule } from '@astra/core'
import { FACTS, type Fact, type FactValue } from '../pack'
import { applicabilityAssessment } from './applicability'
import { planWorkers, profileText, runPool, runWorker } from './assess'
import { overlayFor, planRules } from './plan'
import { hasSavedProfile, runProfile } from './profile'
import { countersOf, undecided } from './record'
import type { ModelFailure, ScanEvent, ScanInput, ScanResult, UndeterminedReason } from './types'
import { challenge, verifyMechanically } from './verify'

export * from './types'
export { NotScannableError, overlayFor, planRules } from './plan'
export { hasSavedProfile } from './profile'
export { notApplicableSentence } from './applicability'
export { RULES_PER_WORKER } from './assess'
export { countersOf, undecided } from './record'

/**
 * Runs one scan over a repository snapshot: profile the system, set aside rules the profile makes
 * not applicable, assess the rest with one worker per family, check every citation, and report.
 *
 * It only reads the snapshot and only produces assessments. Turning them into proposals, and
 * anything else that touches the database, is the caller's work.
 */
export async function runScan(input: ScanInput, onEvent: (e: ScanEvent) => void): Promise<ScanResult> {
  const { budget, signal } = input
  const startedAt = budget.used
  const spent = () => budget.used - startedAt
  const plan = planRules(input.rules, input.pack, input.scope)
  const planned = plan.flatMap((p) => p.rules)
  const ruleOf = new Map<string, ParsedRule>(planned.map((r) => [r.groupId, r]))
  const decided = new Map<string, Assessment>()
  const reasons = new Map<string, UndeterminedReason>()
  const modelFailures: ModelFailure[] = []
  const verify: ScanResult['verify'] = {}
  const catI = new Set(input.treatAsCatI ?? [])
  // Answers that wait for their check count as answered, not yet as assessed.
  const raw = new Map<string, Assessment>()
  // Rules a worker still at work has answered, so the count moves with every answer and not only when a worker ends.
  const heard = new Set<string>()
  const counters = () => onEvent({ kind: 'counters', counters: { ...countersOf(planned.length, decided.values(), spent(), [...new Set([...raw.keys(), ...heard])].filter((g) => !decided.has(g)).length), ...(budget.detail ? { tokenDetail: { ...budget.detail } } : {}) } })

  // 1. Profile
  onEvent({ kind: 'phase', phase: 'profile' })
  let facts = { ...Object.fromEntries(FACTS.map((f) => [f, 'unknown'])), ...input.profile.facts } as Record<Fact, FactValue>
  let notes = ''
  if (planned.length && !((input.scope.kind === 'rules' || input.profileCurrent) && hasSavedProfile(input.profile))) {
    const p = await runProfile(input, (event) => onEvent({ kind: 'worker', worker: 'profile', event }))
    facts = p.facts
    notes = p.notes
    if (p.failure) modelFailures.push(p.failure)
  }
  const profile = profileText(facts, notes || input.profile.notes)

  // 2. Applicability
  onEvent({ kind: 'phase', phase: 'applicability' })
  for (const r of planned) {
    const a = applicabilityAssessment(r, overlayFor(r, input.pack), facts, input.profile.locked)
    if (a) decided.set(r.groupId, a)
  }
  counters()

  // 3. Assess
  onEvent({ kind: 'phase', phase: 'assess' })
  for (const a of input.answered ?? []) if (ruleOf.has(a.groupId) && !decided.has(a.groupId)) raw.set(a.groupId, a)
  const toAssess = plan.map((p) => ({ family: p.family, rules: p.rules.filter((r) => !decided.has(r.groupId) && !raw.has(r.groupId)) })).filter((p) => p.rules.length)
  await runPool(planWorkers(toAssess), input.workerCount, async (worker) => {
    const out = await runWorker(input, worker, profile, (event) => onEvent({ kind: 'worker', worker: worker.name, event }), (assessment) => {
      onEvent({ kind: 'answer', assessment })
      if (heard.has(assessment.groupId)) return
      heard.add(assessment.groupId)
      counters()
    })
    for (const [g, a] of out.assessments) raw.set(g, a)
    for (const [g, why] of out.reasons) reasons.set(g, why)
    if (out.failure) modelFailures.push(out.failure)
    counters()
  })

  // 4. Verify
  onEvent({ kind: 'phase', phase: 'verify' })
  for (const r of planned) {
    const early = decided.get(r.groupId)
    if (early) {
      onEvent({ kind: 'assessment', assessment: early, dropped: 0 })
      continue
    }
    const answer = raw.get(r.groupId)
    if (!answer) {
      decided.set(r.groupId, undecided(r.groupId, reasons.get(r.groupId) ?? 'no_answer'))
      if (!reasons.has(r.groupId)) reasons.set(r.groupId, 'no_answer')
      continue
    }
    const checked = verifyMechanically(answer, input.workspace)
    let assessment = checked.assessment
    if (assessment.status === 'undetermined') {
      const setAside = answer.status !== 'undetermined'
      reasons.set(r.groupId, setAside ? 'no_evidence' : 'model')
      if (setAside) assessment = { ...undecided(r.groupId, 'no_evidence'), rationale: `${undecided(r.groupId, 'no_evidence').rationale} The scan had answered ${answer.status.replaceAll('_', ' ')}: ${answer.rationale}`.trim() }
    } else if ((assessment.status === 'open' || assessment.status === 'not_a_finding') && (input.depth === 'deep' || (assessment.status === 'not_a_finding' && (r.severity === 'high' || catI.has(r.groupId))))) {
      // A wrong Not a finding on a CAT I rule is the worst error, so it gets a second review in every scan.
      const second = await challenge(input, ruleOf.get(r.groupId)!, assessment)
      assessment = second.assessment
      verify[r.groupId] = { ran: second.ran, agreed: second.agreed }
      if (second.failure) modelFailures.push(second.failure)
    }
    decided.set(r.groupId, assessment)
    onEvent({ kind: 'assessment', assessment, dropped: checked.dropped })
    counters()
  }

  // 5. Record
  onEvent({ kind: 'phase', phase: 'record' })
  counters()
  const assessments = planned.map((r) => decided.get(r.groupId)!)
  const undetermined = assessments.filter((a) => a.status === 'undetermined').map((a) => a.groupId)
  const unfinished = undetermined.some((g) => reasons.get(g) === 'budget' || reasons.get(g) === 'stopped')
  return {
    state: signal?.aborted ? 'stopped' : budget.used >= budget.limit && unfinished ? 'budget_exhausted' : 'completed',
    profileFacts: facts, profileNotes: notes, assessments, undetermined, reasons: Object.fromEntries(reasons), verify, modelFailures, tokens: spent(),
  }
}

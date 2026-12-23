import type { Assessment } from '@astra/core'
import type { Counters } from './types'

/** The running totals shown while a scan is in progress. */
export function countersOf(planned: number, assessments: Iterable<Assessment>, tokens: number, waiting = 0): Counters {
  const c: Counters = { planned, answered: waiting, assessed: 0, open: 0, notAFinding: 0, notApplicable: 0, undetermined: 0, tokens }
  for (const a of assessments) {
    c.assessed++
    c.answered++
    if (a.status === 'open') c.open++
    else if (a.status === 'not_a_finding') c.notAFinding++
    else if (a.status === 'not_applicable') c.notApplicable++
    else c.undetermined++
  }
  return c
}

const WHY: Record<string, string> = {
  no_evidence: 'The scan reached a conclusion, but none of the code it cited could be confirmed in the repository, so the conclusion was set aside.',
  no_answer: 'The model finished without recording an answer for this rule.',
  malformed_reply: 'The model answered in a form that could not be read, twice.',
  provider_error: 'The AI provider failed while this rule was being assessed.',
  budget: 'The scan reached its token budget before this rule was assessed.',
  step_limit: 'The model used all its steps without recording an answer for this rule.',
  stopped: 'The scan was stopped before this rule was assessed.',
}

/** The placeholder assessment for a rule the scan could not decide. */
export function undecided(groupId: string, reason: string): Assessment {
  return { groupId, status: 'undetermined', confidence: 'low', rationale: WHY[reason] ?? 'The scan could not decide this rule.', findingDetails: '', citations: [] }
}

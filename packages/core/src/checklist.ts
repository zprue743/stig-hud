import type { Severity, Status } from './types'

export interface Decision {
  status: Status
  findingDetails: string
  comments: string
  severityOverride?: Severity | null
  overrideJustification?: string
  evidenceCount: number
}
export type DecisionError = 'finding_details_required' | 'comment_required' | 'evidence_or_comment_required' | 'justification_required'

export const DECISION_ERROR_TEXT: Record<DecisionError, string> = {
  finding_details_required: 'Open needs finding details that say what is wrong.',
  comment_required: 'Not applicable needs a comment that says why.',
  evidence_or_comment_required: 'Not a finding needs a comment or at least one piece of evidence.',
  justification_required: 'Changing the severity needs a justification.',
}

const blank = (s: string | undefined | null) => !s || s.trim() === ''

/** The rules of spec section 5.4 for a status a person sets. */
export function validateDecision(d: Decision): DecisionError[] {
  const errors: DecisionError[] = []
  if (d.status === 'open' && blank(d.findingDetails)) errors.push('finding_details_required')
  if (d.status === 'not_applicable' && blank(d.comments)) errors.push('comment_required')
  if (d.status === 'not_a_finding' && blank(d.comments) && d.evidenceCount < 1) errors.push('evidence_or_comment_required')
  if (d.severityOverride && blank(d.overrideJustification)) errors.push('justification_required')
  return errors
}

export const STATUSES: readonly Status[] = ['not_reviewed', 'open', 'not_a_finding', 'not_applicable']
export const SEVERITIES: readonly Severity[] = ['high', 'medium', 'low']

export function summarize(items: { status: Status; severity: Severity }[]): Record<Severity, Record<Status, number>> {
  const zero = (): Record<Status, number> => ({ not_reviewed: 0, open: 0, not_a_finding: 0, not_applicable: 0 })
  const out: Record<Severity, Record<Status, number>> = { high: zero(), medium: zero(), low: zero() }
  for (const i of items) out[i.severity][i.status]++
  return out
}

const DAY_MS = 24 * 60 * 60 * 1000
export const DUE_SOON_DAYS = 14

/** When a manual Not a finding must be looked at again. `null` days means timed re-review is off. */
export function reviewDueAt(reviewedAt: Date, days: number | null): Date | null {
  return days === null ? null : new Date(reviewedAt.getTime() + days * DAY_MS)
}

export function reviewState(dueAt: Date | null, now: Date): 'none' | 'ok' | 'due_soon' | 'overdue' {
  if (!dueAt) return 'none'
  const left = dueAt.getTime() - now.getTime()
  if (left < 0) return 'overdue'
  return left <= DUE_SOON_DAYS * DAY_MS ? 'due_soon' : 'ok'
}

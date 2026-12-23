import type { Assessment, Severity, Status } from './types'

export type ManualReviewReason = 'no_verified_code_citation' | 'not_high_confidence' | 'verify_pass_missing' | 'verify_pass_disagreed'
export type Offer = { kind: 'proposal'; status: Status } | { kind: 'manual_review'; reasons: ManualReviewReason[] }

export const MANUAL_REVIEW_TEXT: Record<ManualReviewReason, string> = {
  no_verified_code_citation: 'none of the evidence it cited is code that could be confirmed in the repository',
  not_high_confidence: 'its confidence was not high',
  verify_pass_missing: 'the second review did not run',
  verify_pass_disagreed: 'the second review disagreed',
}

const DOCUMENT = /\.(md|mdx|markdown|txt|rst|adoc|asciidoc|pdf|docx?|rtf|odt|pptx?|xlsx?)$/i
const DOCUMENT_NAME = /^(readme|license|licence|changelog|changes|notice|authors|contributing|security|code_of_conduct)$/i

/** True when a path is prose rather than code or configuration. A document that says a control exists is not the control. */
export function isDocumentPath(path: string): boolean {
  const name = path.split('/').pop() ?? path
  return DOCUMENT.test(name) || DOCUMENT_NAME.test(name)
}

/** CAT I by the benchmark or by override. An override downward does not lift the safeguard. */
export function isCatI(rule: { severity: Severity }, item: { severityOverride?: Severity | null }): boolean {
  return rule.severity === 'high' || item.severityOverride === 'high'
}

/** An Open result the scan was not sure of: still offered, but labelled and left out of bulk accept. */
export function needsCloserLook(a: Pick<Assessment, 'status' | 'confidence'>): boolean {
  return a.status === 'open' && a.confidence !== 'high'
}

/**
 * What a scan may offer for one decided result. The citations passed in are the verified ones.
 *
 * A wrong Not a finding hides a real problem, so on a CAT I rule it is offered only when confidence
 * is high, verified evidence points at code, and a second review ran and agreed. Otherwise there is
 * no proposal and a person decides, with the reasons shown.
 */
export function offerFor(a: Assessment, rule: { severity: Severity }, item: { severityOverride?: Severity | null }, verify: { ran: boolean; agreed: boolean }): Offer {
  if (a.status === 'undetermined') throw new Error('An undetermined result is not offered.')
  if (a.status !== 'not_a_finding' || !isCatI(rule, item)) return { kind: 'proposal', status: a.status }
  const reasons: ManualReviewReason[] = []
  if (!a.citations.some((c) => !isDocumentPath(c.path))) reasons.push('no_verified_code_citation')
  if (a.confidence !== 'high') reasons.push('not_high_confidence')
  if (!verify.ran) reasons.push('verify_pass_missing')
  else if (!verify.agreed) reasons.push('verify_pass_disagreed')
  return reasons.length ? { kind: 'manual_review', reasons } : { kind: 'proposal', status: 'not_a_finding' }
}

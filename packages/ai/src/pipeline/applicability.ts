import type { Assessment, ParsedRule } from '@astra/core'
import { notApplicable, type Fact, type FactValue, type RuleOverlay } from '../pack'

const sentences = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean)

/** The sentence of the rule's own check text that says when it does not apply. */
export function notApplicableSentence(rule: ParsedRule): string | null {
  return sentences(rule.checkText).find((s) => /not applicable|\bis NA\b/i.test(s)) ?? null
}

/**
 * Proposes Not applicable for a rule whose condition over the system profile holds, with no model
 * call. A rule that depends on an unknown fact is not decided here and goes on to be assessed.
 */
export function applicabilityAssessment(rule: ParsedRule, overlay: RuleOverlay, facts: Record<Fact, FactValue>, locked: Fact[]): Assessment | null {
  if (!notApplicable(overlay, facts)) return null
  const when = Object.entries(overlay.notApplicableWhen ?? {}) as [Fact, 'yes' | 'no'][]
  const said = when.map(([f, v]) => `${f} is ${v}`).join(' and ')
  const byPerson = when.every(([f]) => locked.includes(f))
  const sentence = notApplicableSentence(rule)
  return {
    groupId: rule.groupId,
    status: 'not_applicable',
    confidence: byPerson ? 'high' : 'medium',
    rationale: `The system profile records that ${said}${byPerson ? ', set by a reviewer' : ', as found by the scan'}. The rule does not apply to a system like that.`,
    findingDetails: `${sentence ? `The check states: "${sentence}" ` : ''}The system profile records that ${said}.`,
    citations: [],
  }
}

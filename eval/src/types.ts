export type Expected = 'open' | 'not_a_finding' | 'not_applicable' | 'cannot_tell_from_code'
export type Got = Expected | 'no_answer'
export type Confidence = 'high' | 'medium' | 'low'

export interface Answer {
  groupId: string
  expected: Expected
  why: string
  evidencePaths: string[]
}

export interface Citation {
  path: string
  startLine: number
  endLine: number
  quote: string
}

export interface Outcome {
  groupId: string
  got: Got
  confidence: Confidence
  rationale: string
  citations: Citation[]
  citationsValid: number
  citationsTotal: number
  tokens: number
  inputTokens: number
  outputTokens: number
  steps: number
  error?: string
}

export interface Score {
  n: number
  correct: number
  /** Expected open, answered not_a_finding or not_applicable: a real problem hidden. */
  falseNotAFinding: number
  falseNotAFindingHighConfidence: number
  /** Expected not_a_finding or not_applicable, answered open. */
  falseOpen: number
  /** Expected cannot_tell_from_code, answered with a status. */
  missedCannotTell: number
  /** Expected a status, answered cannot_tell_from_code or gave no answer. */
  abstained: number
  citationValidity: number
  tokensPerRule: number
  codeAnswerable: { n: number; correct: number }
  cannotTell: { n: number; correct: number }
}

export interface Rule {
  groupId: string
  ruleId: string
  stigId: string
  severity: 'high' | 'medium' | 'low'
  title: string
  discussion: string
  check: string
  fix: string
}

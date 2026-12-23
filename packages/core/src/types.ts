export type Severity = 'high' | 'medium' | 'low'
export type Status = 'not_reviewed' | 'open' | 'not_a_finding' | 'not_applicable'
export type AssessedStatus = 'open' | 'not_a_finding' | 'not_applicable' | 'undetermined'
export type Confidence = 'high' | 'medium' | 'low'
export type CheckMethod = 'code' | 'config' | 'documents' | 'interview'
/** Per team, lowest to highest. Admin is a flag on the user, not a role. */
export type Role = 'report_reader' | 'viewer' | 'reviewer' | 'lead'

export interface ParsedRule {
  groupId: string
  ruleId: string
  stigId: string
  severity: Severity
  title: string
  discussion: string
  checkText: string
  fixText: string
  ccis: string[]
  legacyIds: string[]
  contentHash: string
}

export interface ParsedBenchmark {
  title: string
  version: number
  release: number
  releaseDate: string | null
  rules: ParsedRule[]
}

export interface Citation {
  path: string
  startLine: number
  endLine: number
  quote: string
}

export interface Assessment {
  groupId: string
  status: AssessedStatus
  confidence: Confidence
  rationale: string
  findingDetails: string
  citations: Citation[]
}

export interface ItemState {
  groupId: string
  status: Status
  findingDetails: string
  comments: string
  severityOverride: Severity | null
  overrideJustification: string
  needsRereview: boolean
}

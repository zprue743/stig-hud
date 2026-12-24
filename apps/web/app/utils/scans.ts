import type { Severity, Status } from '@astra/core'

export type Confidence = 'high' | 'medium' | 'low'
export const CONFIDENCE_LABEL: Record<Confidence, string> = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' }

export interface ProposalEvidence { path: string; startLine: number; endLine: number; commitSha: string | null; quote: string }
export type RegressionCause = 'code_changed' | 'dependency_or_config_changed' | 'stig_changed' | 'profile_changed' | 'nothing_relevant_changed'
export interface RegressionCommit { sha: string; author: string; date: string; message: string; prNumber: number | null; files: string[]; url?: string | null; prUrl?: string | null }
export interface RegressionView {
  causes: RegressionCause[]; commits: RegressionCommit[]; relevantFiles: string[]; changedFacts: string[]
  modelChanged: boolean; packChanged: boolean; fromCommit: string; toCommit: string; compared: boolean; modelFrom: string; modelTo: string
  ruleText?: { before: string; after: string } | null
}
/** The spec's wording for each cause (section 8.1). */
export const CAUSE_LABEL: Record<RegressionCause, string> = {
  code_changed: 'Your code changed', dependency_or_config_changed: 'A dependency or configuration changed', stig_changed: 'The STIG changed',
  profile_changed: 'The system profile changed', nothing_relevant_changed: 'Nothing relevant changed',
}
export interface ProposalFlags { catI?: boolean; needsCloserLook?: boolean }
export interface Proposal {
  id: string; scanId: string; itemId: string; groupId: string; status: Status; confidence: Confidence
  rationale: string; draftFindingDetails: string; flags: ProposalFlags
  severity: Severity; severityOverride: Severity | null; currentStatus: Status; createdAt: string
  evidence: ProposalEvidence[]
  regression?: RegressionView | null
}
/** The short form the checklist rows carry. */
export interface ProposalBrief { id: string; status: Status; confidence: Confidence; flags: ProposalFlags; regression?: boolean }

export type ScanState = 'queued' | 'running' | 'completed' | 'stopped' | 'failed' | 'budget_exhausted'
export const SCAN_STATE_LABEL: Record<string, string> = {
  queued: 'Waiting to start', running: 'Running', completed: 'Completed', stopped: 'Stopped', failed: 'Failed', budget_exhausted: 'Stopped at the token limit',
}
export const scanActive = (state: string) => state === 'queued' || state === 'running'

export const PHASE_LABEL: Record<string, string> = {
  profile: 'Reading the system', applicability: 'Deciding which rules apply', assess: 'Assessing rules', verify: 'Second review', record: 'Recording results',
}
export const PHASES = ['profile', 'applicability', 'assess', 'verify', 'record']

export interface ScanCounters { planned?: number; answered?: number; assessed?: number; open?: number; notAFinding?: number; notApplicable?: number; undetermined?: number; tokens?: number }
export interface ScanRow {
  id: string; ref: string; commitSha: string | null; trigger: string; scope: { kind: string; groupIds?: string[] }; depth: string; state: string; phase: string | null
  counters: ScanCounters; tokensUsed: number; tokenBudget: number; models: Record<string, string>; error: string | null
  startedByName: string | null; createdAt: string; finishedAt: string | null
}

export function scopeLabel(scope: ScanRow['scope']): string {
  if (scope.kind === 'rules') return scope.groupIds?.length === 1 ? scope.groupIds[0]! : `${scope.groupIds?.length ?? 0} selected rules`
  return scope.kind === 'changed' ? 'What changed' : 'Every rule'
}
/** 1234567 as "1.2M", for token counts. */
export function compact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 10_000) return `${Math.round(n / 1000)}k`
  return n.toLocaleString('en-US')
}

export type FactValue = 'yes' | 'no' | 'unknown'
export interface SystemProfile { facts: Record<string, { value: FactValue; locked: boolean }>; notes: string; editedBy: string | null; updatedAt: string | null }
/** The questions a system profile answers, in the order the editor asks them. */
export const FACT_QUESTION: Record<string, string> = {
  web_ui: 'Does it have a web interface that people use in a browser?',
  rest_api: 'Does it offer a REST or other HTTP API?',
  soap_or_ws_security: 'Does it use SOAP or WS-Security messages?',
  saml: 'Does it use SAML assertions?',
  pki_client_auth: 'Do users or services sign in with certificates (PKI)?',
  password_auth: 'Does it check passwords itself?',
  delegated_identity_provider: 'Does it hand sign-in to an identity provider?',
  mobile_code: 'Does it deliver mobile code, such as scripts, applets or macros, to clients?',
  file_upload: 'Does it accept file uploads?',
  sql_database: 'Does it use a SQL database?',
  xml_parsing: 'Does it parse XML?',
  classified_data: 'Does it handle classified data?',
  pii: 'Does it handle personal information?',
  multi_tier_dmz: 'Is it deployed in tiers, with a DMZ between users and data?',
  native_code: 'Does it include native code, such as C or C++?',
}

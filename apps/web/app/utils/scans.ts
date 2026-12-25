import { FACT_QUESTION as CORE_FACT_QUESTION, type Severity, type Status } from '@astra/core/browser'

export type Confidence = 'high' | 'medium' | 'low'
export const CONFIDENCE_LABEL: Record<Confidence, string> = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' }

export interface ProposalEvidence { path: string; startLine: number; endLine: number; commitSha: string | null; quote: string }
export type RegressionCause = 'code_changed' | 'dependency_or_config_changed' | 'stig_changed' | 'profile_changed' | 'nothing_relevant_changed'
export interface RegressionCommit { sha: string; author: string; date: string; message: string; prNumber: number | null; files: string[]; url?: string | null; prUrl?: string | null }
export interface RegressionView {
  causes: RegressionCause[]; commits: RegressionCommit[]; relevantFiles: string[]; changedFacts: string[]
  modelChanged: boolean; packChanged: boolean; fromCommit: string; toCommit: string; compared: boolean; modelFrom: string; modelTo: string
  ruleText?: { before: string; after: string } | null
  /** "pull request" or "merge request", as the repository's code host calls it. */
  requestName: string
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

export interface ScanCounters { planned?: number; answered?: number; assessed?: number; open?: number; notAFinding?: number; notApplicable?: number; undetermined?: number; tokens?: number; tokenDetail?: TokenDetail }
/** Where a scan's tokens went: by phase, and by what was sent and written. Cached input is part of input, reasoning part of output. */
export interface TokenDetail { profile: number; assess: number; verify: number; input: number; cachedInput: number; output: number; reasoning: number }
export interface ScanRow {
  id: string; repositoryId: string; ref: string; commitSha: string | null; trigger: string; scope: { kind: string; groupIds?: string[] }; depth: string; state: string; phase: string | null
  counters: ScanCounters; tokensUsed: number; tokenBudget: number; models: Record<string, string>; error: string | null
  agentName?: string | null; startedByName: string | null; createdAt: string; finishedAt: string | null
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
export const FACT_QUESTION: Record<string, string> = CORE_FACT_QUESTION

/** A review an outside agent did itself, as opposed to a scan ASTRA ran. */
export const isAgentReview = (s: { trigger: string }) => s.trigger === 'agent'

/** Who or what started a scan, in words. */
export function startedBy(s: { trigger: string; startedByName?: string | null; agentName?: string | null }): string {
  if (s.trigger === 'agent' || s.agentName) {
    const agent = s.agentName || 'an agent'
    return s.startedByName ? `${s.startedByName}, through ${agent}` : `Someone who has left, through ${agent}`
  }
  if (s.startedByName) return s.startedByName
  return ({ manual: 'Someone who has left', push: 'A push', pull_request: 'A change request', weekly: 'The weekly scan', fix_verification: 'A fix check' } as Record<string, string>)[s.trigger] ?? s.trigger
}

/** Scans that settled fewer rules than this say too little about what a rule costs. */
const MIN_SETTLED = 5

/**
 * About how many tokens one rule has cost in this repository's finished scans: the middle value of
 * tokens used over rules settled. Rules a scan left undecided are not counted, so the figure errs high.
 */
export function tokensPerRule(scans: readonly ScanRow[]): number | null {
  const each = scans.flatMap((s) => {
    const settled = (s.counters.open ?? 0) + (s.counters.notAFinding ?? 0) + (s.counters.notApplicable ?? 0)
    const finished = s.state === 'completed' || s.state === 'budget_exhausted' || s.state === 'stopped'
    return finished && settled >= MIN_SETTLED && s.tokensUsed > 0 ? [s.tokensUsed / settled] : []
  }).sort((a, b) => a - b)
  return each.length ? Math.round(each[Math.floor((each.length - 1) / 2)]!) : null
}

/** One or two sentences on where a scan's tokens went, or null for a scan that recorded no breakdown. */
export function tokenBreakdown(d: TokenDetail | undefined): string | null {
  if (!d) return null
  const phases = [['Reading the system', d.profile], ['assessing rules', d.assess], ['second review', d.verify]] as const
  const used = phases.filter(([, n]) => n > 0).map(([label, n]) => `${label} ${compact(n)}`).join(', ')
  if (!used) return null
  const wrote = `wrote ${compact(d.output)}${d.reasoning > 0 ? `, ${compact(d.reasoning)} of them reasoning` : ''}.`
  const sent = d.cachedInput > 0
    ? `Of ${compact(d.input)} tokens sent to the model, ${compact(d.cachedInput)} were a repeat of earlier steps that the provider had cached. The model ${wrote}`
    : `The model was sent ${compact(d.input)} tokens and ${wrote}`
  return `${used[0]!.toUpperCase()}${used.slice(1)}. ${sent}`
}

/** Every token a scan sent and received, uncounted by the limit's weighting, when it differs from what the limit counted. */
export function rawTokens(d: TokenDetail | undefined, counted: number): number | null {
  if (!d) return null
  const raw = d.input + d.output
  return raw > counted ? raw : null
}

/** A running scan that has shown nothing for this long is waiting on something, usually one model call. */
const QUIET_AFTER_MS = 2 * 60_000

/** Whole minutes since a running scan last showed activity, once that is long enough to mention; otherwise null. */
export function quietMinutes(lastActivityAt: string | undefined, now: number): number | null {
  if (!lastActivityAt) return null
  const quiet = now - Date.parse(lastActivityAt)
  return quiet >= QUIET_AFTER_MS ? Math.floor(quiet / 60_000) : null
}

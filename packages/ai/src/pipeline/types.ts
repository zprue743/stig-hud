import type { Assessment, ParsedRule } from '@astra/core'
import type { LanguageModel } from 'ai'
import type { AgentEvent, Budget, TokenDetail } from '../agent'
import type { Fact, FactValue, Pack } from '../pack'
import type { Workspace } from '../workspace'

export type ScanScope =
  | { kind: 'full' }
  /** Rules whose accepted evidence or path hints touch a changed file, and rules never assessed. */
  | { kind: 'changed'; changedPaths: string[]; priorEvidencePaths: Record<string, string[]>; neverAssessed: string[] }
  | { kind: 'rules'; groupIds: string[] }

export type ModelRoleName = 'profile' | 'assess' | 'verify'
export interface ScanProfile { facts: Record<Fact, FactValue>; locked: Fact[]; notes: string }

export interface ScanInput {
  workspace: Workspace
  /** Every rule of the checklist's benchmark version. */
  rules: ParsedRule[]
  pack: Pack
  profile: ScanProfile
  scope: ScanScope
  depth: 'standard' | 'deep'
  models: Record<ModelRoleName, LanguageModel>
  /** Shared by every model call of the scan. */
  budget: Budget
  /** The saved profile was written by a scan of this same commit, so reading the system again would tell nothing new. */
  profileCurrent?: boolean
  /** Answers kept from an earlier run of this scan on the same commit. Their rules are not assessed again. */
  answered?: Assessment[]
  workerCount: number
  signal?: AbortSignal
  /** Group IDs of rules a team has raised to CAT I. Rules that are CAT I in the benchmark need not be listed. */
  treatAsCatI?: string[]
  /** Steps one worker may take. */
  maxSteps?: number
  /** The wait before a provider retry. Replaced in tests. */
  sleep?: (ms: number) => Promise<void>
}

export type Phase = 'profile' | 'applicability' | 'assess' | 'verify' | 'record'
/** `answered` counts rules a worker has answered or the profile settled; `assessed` counts the ones whose result has been checked and is final. */
export interface Counters { planned: number; answered: number; assessed: number; open: number; notAFinding: number; notApplicable: number; undetermined: number; tokens: number; tokenDetail?: TokenDetail }

export type ScanEvent =
  | { kind: 'phase'; phase: Phase }
  /** A worker has recorded an answer. It is not checked yet; the caller keeps it so a restart does not ask again. */
  | { kind: 'answer'; assessment: Assessment }
  | { kind: 'worker'; worker: string; event: AgentEvent }
  | { kind: 'assessment'; assessment: Assessment; dropped: number }
  | { kind: 'counters'; counters: Counters }

/** Why a rule could not be decided. */
export type UndeterminedReason = 'model' | 'no_evidence' | 'no_answer' | 'malformed_reply' | 'provider_error' | 'budget' | 'step_limit' | 'stopped'

export interface ModelFailure { role: ModelRoleName; error: string; status?: number }

export interface ScanResult {
  state: 'completed' | 'budget_exhausted' | 'stopped' | 'failed'
  profileFacts: Record<Fact, FactValue>
  /** The profile model's description of the system; empty when the phase did not run. */
  profileNotes: string
  /** One per planned rule, those that could not be decided included. */
  assessments: Assessment[]
  /** Group IDs of the rules that could not be decided. */
  undetermined: string[]
  reasons: Record<string, UndeterminedReason>
  /** The second review of each result that had one: whether it ran, and whether it agreed with the first. */
  verify: Record<string, { ran: boolean; agreed: boolean }>
  /** Provider failures, for marking a model as unusable. */
  modelFailures: ModelFailure[]
  tokens: number
}

import type { StepState } from './running'

export type FixState = 'drafting' | 'verifying' | 'verified' | 'verify_failed' | 'failed' | 'pr_open' | 'merged' | 'closed' | 'discarded'
/** What is being done on a fix right now. The steps are described where the server writes them (server/repos/fixes.ts). */
export interface FixProgress { step: 'queued' | 'fetch' | 'draft' | 'check' | 'open'; startedAt: string; doing?: string; planned?: number; answered?: number }
export interface FixSummary {
  id: string; repositoryId: string; groupIds: string[]; title: string; state: FixState; files: number; prNumber: number | null; prUrl: string | null
  requestName: string; progress: FixProgress | null; createdAt: string; updatedAt: string; createdByName: string | null
}
export interface FileDiff { path: string; kind: 'new' | 'deleted' | 'changed'; added: number; removed: number; hunks: { at: number; lines: { sign: '+' | '-' | ' '; text: string }[] }[] }
export interface FixVerifyDetail { status: string; was: string; confidence: string; rationale: string; findingDetails: string; citations: { path: string; startLine: number; endLine: number }[] }
export interface FixView extends FixSummary {
  summary: string; guidance: string; error: string | null; baseSha: string; branch: string | null; defaultBranch: string; tokensUsed: number
  changes: FileDiff[]
  canOpen: boolean
  verify: { fixed: string[]; worse: string[]; unconfirmed: string[]; checked?: string[]; details?: Record<string, FixVerifyDetail> } | null
  rules: { groupId: string; title: string; severity: 'high' | 'medium' | 'low' }[]
}

/** What a fix's state reads as. The opened states name the request the way the code host does. */
export function fixStateLabel(f: Pick<FixSummary, 'state' | 'requestName' | 'prNumber'> & { files?: number }): string {
  const request = `${f.requestName[0]!.toUpperCase()}${f.requestName.slice(1)}${f.prNumber ? ` ${f.prNumber}` : ''}`
  switch (f.state) {
    case 'drafting': return 'Drafting'
    case 'verifying': return 'Re-assessing the change'
    case 'verified': return 'Ready to open'
    case 'verify_failed': return 'Drafted, not confirmed'
    case 'failed': return f.files ? 'Drafted, not checked' : 'Nothing drafted'
    case 'pr_open': return f.prNumber === null ? `Opening the ${f.requestName}` : `${request} open`
    case 'merged': return `${request} merged`
    case 'closed': return `${request} closed`
    default: return 'Discarded'
  }
}
export const fixWorking = (s: FixState) => s === 'drafting' || s === 'verifying'
/** The request is being made on the code host at this moment: the fix is claimed, and the host has not answered with a number yet. */
export const fixOpening = (f: Pick<FixSummary, 'state' | 'prNumber'>) => f.state === 'pr_open' && f.prNumber === null

export const FIX_STEPS = ['Getting the code', 'Drafting the change', 'Re-checking the change', 'Ready for you']
/** Where each of FIX_STEPS stands for a fix that is being worked on. */
export function fixSteps(f: Pick<FixSummary, 'state' | 'progress'>): { label: string; state: StepState }[] {
  const at = f.state === 'verifying' ? 2 : f.progress?.step === 'draft' ? 1 : f.progress?.step === 'queued' ? -1 : 0
  return FIX_STEPS.map((label, i) => ({ label, state: i < at ? 'done' : i === at ? 'current' : 'pending' }))
}

/**
 * What has happened to a fix's code so far and what the reader can do with it, in plain sentences.
 * ASTRA never writes to a repository until someone opens a request, and never merges one.
 */
export function fixNextSteps(f: Pick<FixView, 'state' | 'requestName' | 'canOpen' | 'defaultBranch' | 'branch'> & { files?: number; prNumber?: number | null }): string[] {
  const untouched = 'Nothing has been written to your repository.'
  const patch = 'Download the patch and run git apply in your checkout to try the change locally.'
  switch (f.state) {
    case 'drafting': return [untouched, 'When the draft is ready you choose what happens to it.']
    case 'verifying': return [untouched, `When the check finishes you can open a draft ${f.requestName} from here, or apply the change yourself. ${patch}`]
    case 'verified': case 'verify_failed': return f.canOpen
      ? [untouched, `"Open ${f.requestName}" puts the change on a new branch and opens a draft ${f.requestName} into ${f.defaultBranch}. ASTRA never merges it.`, `Or apply it yourself. ${patch}`]
      : [untouched, `This connection can only read code, so ASTRA cannot open a ${f.requestName}. An admin can give it write access under Admin, Code hosts.`, patch]
    case 'pr_open': return f.prNumber === null ? [`ASTRA is putting the change on a new branch and opening a draft ${f.requestName} into ${f.defaultBranch}.`] : [`The change is on the branch ${f.branch ?? 'made for it'} as a draft ${f.requestName}. Review and merge it on the code host. ASTRA never merges it.`]
    case 'merged': return [`The ${f.requestName} was merged. Run a scan of ${f.defaultBranch} to propose the new status.`]
    case 'closed': return [`The ${f.requestName} was closed without merging. Its branch is still on the code host until someone deletes it.`]
    case 'failed': return f.files
      ? [untouched, `The draft is kept, but its re-check did not run. Run the re-check again to keep this draft, or ask for another one. ${patch}`]
      : [untouched, 'Ask for another draft below, or discard this one.']
    default: return [untouched]
  }
}

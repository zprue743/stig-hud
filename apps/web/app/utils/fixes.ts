export type FixState = 'drafting' | 'verifying' | 'verified' | 'verify_failed' | 'failed' | 'pr_open' | 'merged' | 'closed' | 'discarded'
export interface FixSummary {
  id: string; repositoryId: string; groupIds: string[]; title: string; state: FixState; files: number; prNumber: number | null; prUrl: string | null
  requestName: string; createdAt: string; updatedAt: string; createdByName: string | null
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

/** A request as its code host writes it: "pull request #2" on GitHub, "merge request !2" on GitLab. */
export const requestLabel = (requestName: string, number: number | null) => (number ? `${requestName} ${requestName === 'merge request' ? '!' : '#'}${number}` : requestName)

/** What a fix's state reads as. The opened states name the request the way the code host does. */
export function fixStateLabel(f: Pick<FixSummary, 'state' | 'requestName' | 'prNumber'> & { files?: number }): string {
  const label = requestLabel(f.requestName, f.prNumber)
  const request = `${label[0]!.toUpperCase()}${label.slice(1)}`
  switch (f.state) {
    case 'drafting': return 'Drafting'
    case 'verifying': return 'Re-assessing the change'
    case 'verified': return 'Ready to open'
    case 'verify_failed': return 'Drafted, not confirmed'
    case 'failed': return f.files ? 'Drafted, not checked' : 'Nothing drafted'
    case 'pr_open': return `${request} open`
    case 'merged': return `${request} merged`
    case 'closed': return `${request} closed`
    default: return 'Discarded'
  }
}
export const fixWorking = (s: FixState) => s === 'drafting' || s === 'verifying'

/** A fix still on its way to the code: being drafted, drafted, or opened and not yet merged. */
const fixPending = (f: Pick<FixSummary, 'state' | 'files'>) => ['drafting', 'verifying', 'verified', 'verify_failed', 'pr_open'].includes(f.state) || (f.state === 'failed' && f.files > 0)

/**
 * The fixes a rule's page shows, from that rule's fixes newest first: every pending one, plus the newest
 * when it is a draft that failed, or merged with no decision on the rule since.
 */
export function relatedFixes(fixes: FixSummary[], item: { status: string; reviewedAt: string | null }): FixSummary[] {
  const undecided = (f: FixSummary) => item.status === 'open' && (!item.reviewedAt || Date.parse(item.reviewedAt) < Date.parse(f.updatedAt))
  return fixes.filter((f, i) => fixPending(f) || (i === 0 && (f.state === 'failed' || (f.state === 'merged' && undecided(f)))))
}

/** Whether a rule can get a first fix, another one beside an opened request, or none while a draft is waiting to be read. */
export function draftChoice(fixes: FixSummary[]): 'first' | 'another' | 'none' {
  const pending = fixes.filter(fixPending)
  return pending.length === 0 ? 'first' : pending.every((f) => f.state === 'pr_open') ? 'another' : 'none'
}

/**
 * What has happened to a fix's code so far and what the reader can do with it, in plain sentences.
 * ASTRA never writes to a repository until someone opens a request, and never merges one.
 */
export function fixNextSteps(f: Pick<FixView, 'state' | 'requestName' | 'canOpen' | 'defaultBranch' | 'branch'> & { files?: number }): string[] {
  const untouched = 'Nothing has been written to your repository.'
  const patch = 'Download the patch and run git apply in your checkout to try the change locally.'
  switch (f.state) {
    case 'drafting': return [untouched, 'When the draft is ready you choose what happens to it.']
    case 'verifying': return [untouched, `When the check finishes you can open a draft ${f.requestName} from here, or apply the change yourself. ${patch}`]
    case 'verified': case 'verify_failed': return f.canOpen
      ? [untouched, `"Open ${f.requestName}" puts the change on a new branch and opens a draft ${f.requestName} into ${f.defaultBranch}. ASTRA never merges it.`, `Or apply it yourself. ${patch}`]
      : [untouched, `This connection can only read code, so ASTRA cannot open a ${f.requestName}. An admin can give it write access under Admin, Code hosts.`, patch]
    case 'pr_open': return [`The change is on the branch ${f.branch ?? 'made for it'} as a draft ${f.requestName}. Review and merge it on the code host. ASTRA never merges it.`]
    case 'merged': return [`The ${f.requestName} was merged. Run a scan of ${f.defaultBranch} to propose the new status.`]
    case 'closed': return [`The ${f.requestName} was closed without merging. Its branch is still on the code host until someone deletes it.`]
    case 'failed': return f.files
      ? [untouched, `The draft is kept, but its re-check did not run. Run the re-check again to keep this draft, or ask for another one. ${patch}`]
      : [untouched, 'Ask for another draft below, or discard this one.']
    default: return [untouched]
  }
}

export type FixState = 'drafting' | 'verifying' | 'verified' | 'verify_failed' | 'failed' | 'pr_open' | 'merged' | 'closed' | 'discarded'
export interface FixSummary {
  id: string; repositoryId: string; groupIds: string[]; title: string; state: FixState; files: number; prNumber: number | null; prUrl: string | null
  requestName: string; createdAt: string; updatedAt: string; createdByName: string | null
}
export interface FileDiff { path: string; kind: 'new' | 'deleted' | 'changed'; added: number; removed: number; hunks: { at: number; lines: { sign: '+' | '-' | ' '; text: string }[] }[] }
export interface FixView extends FixSummary {
  summary: string; guidance: string; error: string | null; baseSha: string; branch: string | null; defaultBranch: string; tokensUsed: number
  changes: FileDiff[]
  verify: { fixed: string[]; worse: string[]; unconfirmed: string[] } | null
  rules: { groupId: string; title: string; severity: 'high' | 'medium' | 'low' }[]
}

/** What a fix's state reads as. The opened states name the request the way the code host does. */
export function fixStateLabel(f: Pick<FixSummary, 'state' | 'requestName' | 'prNumber'>): string {
  const request = `${f.requestName[0]!.toUpperCase()}${f.requestName.slice(1)}${f.prNumber ? ` ${f.prNumber}` : ''}`
  switch (f.state) {
    case 'drafting': return 'Drafting'
    case 'verifying': return 'Re-assessing the change'
    case 'verified': return 'Ready to open'
    case 'verify_failed': return 'Drafted, not confirmed'
    case 'failed': return 'Nothing drafted'
    case 'pr_open': return `${request} open`
    case 'merged': return `${request} merged`
    case 'closed': return `${request} closed`
    default: return 'Discarded'
  }
}
export const fixWorking = (s: FixState) => s === 'drafting' || s === 'verifying'

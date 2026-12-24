import type { StepState } from './running'

export type FixState = 'drafting' | 'verifying' | 'verified' | 'verify_failed' | 'failed' | 'pr_open' | 'merged' | 'closed' | 'discarded'
/** What is being done on a fix right now. The steps are described where the server writes them (server/repos/fixes.ts). */
export interface FixProgress { step: 'queued' | 'fetch' | 'draft' | 'check' | 'open'; startedAt: string; doing?: string; planned?: number; answered?: number }
export interface FixSummary {
  id: string; repositoryId: string; groupIds: string[]; title: string; state: FixState; files: number; prNumber: number | null; prUrl: string | null
  requestName: string; progress: FixProgress | null; createdAt: string; updatedAt: string; createdByName: string | null
}
export interface FileDiff { path: string; kind: 'new' | 'deleted' | 'changed'; added: number; removed: number; hunks: { at: number; lines: { sign: '+' | '-' | ' '; text: string }[] }[] }
export interface FixVerifyDetail { status: string; was: string; confidence: string; rationale: string; findingDetails: string; citations: { path: string; startLine: number; endLine: number }[]; /** Why an undecided rule was left undecided; 'model' when the model judged that code cannot answer it. */ reason?: string }
export interface FindingCheck { addressed: 'yes' | 'no' | 'unsure'; reason: string; evidenceNeeded: string; howToTest: string[] }
export interface FixView extends FixSummary {
  summary: string; guidance: string; error: string | null; baseSha: string; branch: string | null; defaultBranch: string; tokensUsed: number
  changes: FileDiff[]
  canOpen: boolean
  verify: { fixed: string[]; worse: string[]; unconfirmed: string[]; checked?: string[]; details?: Record<string, FixVerifyDetail>; findings?: Record<string, FindingCheck> } | null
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

/** Whether the model itself judged that code cannot answer the rule, rather than the re-check being cut short. */
export const codeCannotTell = (d: FixVerifyDetail | undefined): boolean => d?.status === 'undetermined' && (d.reason ? d.reason === 'model' : d.findingDetails !== '')

/** The rules a re-check left open only because code does not hold the answer. A rule it never reads is one of them. */
export const outsideCode = (v: NonNullable<FixView['verify']>): string[] => v.unconfirmed.filter((g) => codeCannotTell(v.details?.[g]) || (!!v.checked && !v.checked.includes(g)))

export interface FixVerdict { tone: 'good' | 'caution' | 'bad'; title: string; body: string; steps: string[]; after: string }
/** What the re-check means for the reader and what to do now. Null while there is no finished re-check to speak of. */
export function fixVerdict(f: Pick<FixView, 'state' | 'canOpen' | 'verify' | 'error' | 'requestName' | 'defaultBranch' | 'groupIds'>): FixVerdict | null {
  const v = f.verify
  const merged = f.state === 'merged'
  const opened = f.state === 'pr_open'
  if (!v || f.error || !(merged || opened || f.state === 'verified' || f.state === 'verify_failed')) return null
  const names = (ids: string[]) => ids.join(', ')
  const say = (ids: string[], one: string, many: string) => `${names(ids)} ${ids.length === 1 ? one : many}`
  const outside = outsideCode(v)
  const stillOpen = v.unconfirmed.filter((g) => v.details?.[g]?.status === 'open')
  const cutShort = v.unconfirmed.filter((g) => !outside.includes(g) && !stillOpen.includes(g))
  const findings = f.groupIds.map((g) => v.findings?.[g]).filter((x) => !!x)
  const left = findings.filter((x) => x.addressed === 'no')
  const gone = findings.length === f.groupIds.length && findings.every((x) => x.addressed === 'yes')
  const reasons = (from: FindingCheck[]) => from.map((x) => x.reason).join(' ')
  const needed = outside.map((g) => v.findings?.[g]?.evidenceNeeded).filter(Boolean).join(' ')
  const evidence = `${say(outside, 'stays', 'stay')} Open until a reviewer records ${needed ? `this evidence: ${needed}` : 'the missing evidence.'}`
  const rescan = `${say(f.groupIds, 'stays', 'stay')} Open until a scan of just ${f.groupIds.length === 1 ? 'that rule' : 'those rules'} on ${f.defaultBranch} proposes the new answer and a reviewer accepts it.`
  const after = outside.length ? evidence : rescan

  if (merged) {
    return outside.length
      ? { tone: 'caution', title: `Merged. ${say(outside, 'now needs', 'now need')} evidence from a reviewer.`, body: needed || 'Code alone cannot settle it. The reason under Checks says what is missing.', steps: ['Get that evidence, then open the rule, record it and set the status.'], after: '' }
      : { tone: 'good', title: 'Merged. One step left.', body: '', steps: [`Scan ${names(f.groupIds)} on ${f.defaultBranch}, then accept the answer it proposes.`], after: '' }
  }

  const tries = findings.flatMap((x) => x.howToTest)
  const go = opened
    ? [...(tries.length ? tries : ['Try what changed on the branch.']), `Check that your project's own checks pass. ASTRA has not run the code.`, `If it works, mark the ${f.requestName} ready and merge it.`]
    : f.canOpen
      ? ['Read the change.', `Open the ${f.requestName}. It starts as a draft, so you can test it before merging.`]
      : ['Read the change.', `Download the patch and run git apply in your checkout. This connection can only read code, so ASTRA cannot open a ${f.requestName}.`]
  const wait = opened ? 'Do not merge this yet.' : 'Do not open this yet.'
  const again = opened ? `If the reason is right, close the ${f.requestName} and draft a new fix from the rule. If it is wrong, you can still merge.` : 'If the reason is right, ask for changes below. If it is wrong, you can still go ahead.'

  if (left.length) return { tone: 'bad', title: `${wait} The reported problem is still there.`, body: reasons(left), steps: [again], after }
  if (stillOpen.length) {
    return gone
      ? { tone: 'bad', title: `Look closer first. ${say(stillOpen, 'still assesses', 'still assess')} as Open.`, body: `The reported problem is fixed, but the re-check found something else in the rule. ${reasons(findings)}`, steps: ['Read the reason under Checks.', again], after }
      : { tone: 'bad', title: `${wait} ${say(stillOpen, 'still assesses', 'still assess')} as Open.`, body: 'The re-check read the changed code and found the problem is not fully fixed.', steps: ['Read the reason under Checks.', again], after }
  }
  if (v.worse.length) return { tone: 'bad', title: `${wait} ${say(v.worse, 'may have got worse', 'may have got worse')}.`, body: v.checked ? 'It was Not a finding before, and came back Open on the changed code.' : 'It came back Open. This older check did not compare with the earlier answer, so the change may not be the cause.', steps: ['Read the reason under Checks.', again], after }
  if (gone && outside.length && !cutShort.length) {
    return {
      tone: 'good', title: opened ? 'Recommended: test and merge.' : f.canOpen ? `Recommended: open the ${f.requestName}.` : 'Recommended: apply the patch.',
      body: `The reported problem is fixed. ${reasons(findings)}`, steps: go, after,
    }
  }
  if (cutShort.length) return { tone: 'caution', title: `The re-check has no answer for ${names(cutShort)}.`, body: gone ? `The reported problem is fixed, but the check of the whole rule ended early. ${reasons(findings)}` : 'It ended before reaching one, so it says nothing about whether the change is right.', steps: opened ? go : ['Run the re-check again, under Checks.', 'Or read the change and go ahead if it is right.'], after }
  if (outside.length) return { tone: 'caution', title: `Your call: code alone cannot settle ${outside.length === 1 ? 'this rule' : 'these rules'}.`, body: `${say(outside, 'asks', 'ask')} for evidence that is not in the repository. That is not a sign that the change is wrong.${reasons(findings) ? ` ${reasons(findings)}` : ' Read the change and decide.'}`, steps: go, after }
  return { tone: 'good', title: opened ? 'The re-check passed. Test the change, then merge it.' : f.canOpen ? `The re-check passed. Open the ${f.requestName}.` : 'The re-check passed. Apply the patch.', body: `${say(v.fixed, 'now assesses', 'now assess')} as Not a finding, and no passing rule got worse.`, steps: go, after }
}

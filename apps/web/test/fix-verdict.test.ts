import { expect, test } from 'vitest'
import { fixVerdict, type FixState, type FixVerifyDetail, type FixView } from '../app/utils/fixes'

const G = 'V-222609'
const detail = (over: Partial<FixVerifyDetail>): FixVerifyDetail => ({ status: 'open', was: 'open', confidence: 'medium', rationale: 'r', findingDetails: 'f', citations: [], ...over })
type Verify = NonNullable<FixView['verify']>
const verify = (over: Partial<Verify>): Verify => ({ fixed: [], worse: [], unconfirmed: [], checked: [G], details: {}, ...over })
const fix = (v: Verify | null, state: FixState = 'verify_failed', canOpen = true) => ({ state, canOpen, verify: v, error: null, requestName: 'pull request', defaultBranch: 'main', groupIds: [G] })
const undecided = verify({ unconfirmed: [G], details: { [G]: detail({ status: 'undetermined', reason: 'model' }) } })
const all = (v: ReturnType<typeof fixVerdict>) => [v!.title, v!.body, ...v!.steps, v!.after].join(' ')

test('there is no verdict before a re-check has finished, or once a draft is thrown away', () => {
  expect(fixVerdict(fix(null, 'drafting'))).toBeNull()
  expect(fixVerdict(fix(verify({}), 'verifying'))).toBeNull()
  expect(fixVerdict(fix(verify({ fixed: [G] }), 'discarded'))).toBeNull()
  expect(fixVerdict({ ...fix(verify({ unconfirmed: [G] })), error: 'The re-check did not finish' })).toBeNull()
})

test('a confirmed fix says to open it, then to merge it', () => {
  const v = verify({ fixed: [G], details: { [G]: detail({ status: 'not_a_finding' }) } })
  expect(fixVerdict(fix(v, 'verified'))).toMatchObject({ tone: 'good', title: 'The re-check passed. Open the pull request.' })
  expect(fixVerdict(fix(v, 'pr_open'))!.title).toBe('The re-check passed. Test the change, then merge it.')
})

const gone = { addressed: 'yes' as const, reason: 'Line 3 caps the size.', evidenceNeeded: 'A vulnerability scan report, for example from OWASP ZAP.', howToTest: ['Submit the contact form once.'] }

test('a fixed problem on a rule code cannot settle says to go ahead, how to test, and what the rule still needs', () => {
  const v = { ...undecided, findings: { [G]: gone } }
  const opened = fixVerdict(fix(v, 'pr_open'))!
  expect(opened).toMatchObject({ tone: 'good', title: 'Recommended: test and merge.' })
  expect(opened.body).toMatch(/^The reported problem is fixed\. Line 3 caps the size\./)
  expect(opened.steps[0]).toBe('Submit the contact form once.')
  expect(opened.after).toContain('A vulnerability scan report, for example from OWASP ZAP.')
  expect(fixVerdict(fix(v))!.title).toBe('Recommended: open the pull request.')
})

test('a reported problem that is still there says to redraft, whatever the rule assesses as', () => {
  const v = verify({ fixed: [G], findings: { [G]: { ...gone, addressed: 'no', reason: 'One route has no limit.' } } })
  expect(fixVerdict(fix(v))).toMatchObject({ tone: 'bad', title: 'Do not open this yet. The reported problem is still there.' })
  expect(fixVerdict(fix(v))!.body).toContain('One route has no limit.')
})

test('when the reported problem is fixed but the rule is still open, both are said', () => {
  const v = verify({ unconfirmed: [G], details: { [G]: detail({}) }, findings: { [G]: gone } })
  expect(fixVerdict(fix(v))).toMatchObject({ tone: 'bad', title: 'Look closer first. V-222609 still assesses as Open.' })
  expect(fixVerdict(fix(v))!.body).toContain('The reported problem is fixed')
})

test('without an answer about the reported problem, the reader is told to judge the change, not to run a scan', () => {
  const opened = fixVerdict(fix(undecided, 'pr_open'))!
  expect(opened).toMatchObject({ tone: 'caution', title: 'Your call: code alone cannot settle this rule.' })
  expect(opened.body).toContain('not a sign that the change is wrong')
  expect(opened.steps.join(' ')).toMatch(/merge/i)
  expect(opened.after).toContain('V-222609 stays Open until a reviewer records')
  expect(all(opened)).not.toMatch(/run a scan|full scan/i)
})

test('a rule that is still open, or a passing rule that got worse, says not to go ahead', () => {
  const still = verify({ unconfirmed: [G], details: { [G]: detail({}) } })
  expect(fixVerdict(fix(still))).toMatchObject({ tone: 'bad', title: 'Do not open this yet. V-222609 still assesses as Open.' })
  expect(fixVerdict(fix(still, 'pr_open'))!.title).toBe('Do not merge this yet. V-222609 still assesses as Open.')
  const worse = verify({ fixed: [G], worse: ['V-222603'], details: { [G]: detail({ status: 'not_a_finding' }) } })
  expect(fixVerdict(fix(worse))!.title).toBe('Do not open this yet. V-222603 may have got worse.')
  // The worst news leads when a fix has several rules.
  const mixed = verify({ unconfirmed: [G, 'V-222602'], details: { [G]: detail({ status: 'undetermined', reason: 'model' }), 'V-222602': detail({}) } })
  expect(fixVerdict(fix(mixed))!.tone).toBe('bad')
})

test('a re-check that was cut short asks for another one while the draft can still be checked', () => {
  const cut = verify({ unconfirmed: [G], details: { [G]: detail({ status: 'undetermined', reason: 'budget', findingDetails: '' }) } })
  expect(fixVerdict(fix(cut))!.steps[0]).toContain('Run the re-check again')
  expect(fixVerdict(fix(cut, 'pr_open'))!.steps.join(' ')).not.toContain('Run the re-check again')
  // Saved before the reason was kept: an answer with instructions for the reviewer came from the model.
  const older = verify({ unconfirmed: [G], details: { [G]: detail({ status: 'undetermined' }) } })
  expect(fixVerdict(fix(older))!.tone).toBe('caution')
})

test('a connection that can only read points at the patch instead of a request', () => {
  const v = fixVerdict(fix(undecided, 'verify_failed', false))!
  expect(v.steps.join(' ')).toContain('Download the patch')
  expect(v.steps.join(' ')).not.toContain('Open the pull request')
})

test('after a merge only what is left to do is said', () => {
  expect(fixVerdict(fix(undecided, 'merged'))!.title).toBe('Merged. V-222609 now needs evidence from a reviewer.')
  expect(fixVerdict(fix(verify({ fixed: [G] }), 'merged'))!.steps.join(' ')).toContain('Scan V-222609 on main')
})

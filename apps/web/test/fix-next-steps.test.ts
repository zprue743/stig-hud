import { expect, test } from 'vitest'
import { draftChoice, fixNextSteps, fixStateLabel, relatedFixes, requestLabel, type FixState, type FixSummary } from '../app/utils/fixes'

const fix = (state: FixState, canOpen = true) => ({ state, canOpen, requestName: 'pull request', defaultBranch: 'main', branch: 'astra/v-222609' })

test('until a request is opened, every stage says the repository is untouched', () => {
  for (const state of ['drafting', 'verifying', 'verified', 'verify_failed', 'failed', 'discarded'] as const) {
    expect(fixNextSteps(fix(state))[0]).toBe('Nothing has been written to your repository.')
  }
})

test('a ready draft says what opening does and that it can be applied locally', () => {
  const text = fixNextSteps(fix('verified')).join(' ')
  expect(text).toContain('opens a draft pull request into main')
  expect(text).toContain('ASTRA never merges it')
  expect(text).toContain('git apply')
})

test('a connection that can only read says so and points at the patch', () => {
  const text = fixNextSteps(fix('verified', false)).join(' ')
  expect(text).toContain('can only read code')
  expect(text).toContain('git apply')
  expect(text).not.toContain('puts the change on a new branch')
})

test('an opened request names its branch, and a merged one asks for a scan', () => {
  expect(fixNextSteps(fix('pr_open'))[0]).toContain('astra/v-222609')
  expect(fixNextSteps(fix('merged'))[0]).toContain('Run a scan of main')
})

test('a draft whose re-check never ran is not called nothing', () => {
  const kept = { ...fix('failed'), files: 1, prNumber: null }
  expect(fixStateLabel(kept)).toBe('Drafted, not checked')
  expect(fixNextSteps(kept).join(' ')).toContain('Run the re-check again')
  expect(fixStateLabel({ ...kept, files: 0 })).toBe('Nothing drafted')
})

test("a request's number reads as its number on the code host, not as a count", () => {
  expect(fixStateLabel({ state: 'pr_open', requestName: 'pull request', prNumber: 2 })).toBe('Pull request #2 open')
  expect(fixStateLabel({ state: 'merged', requestName: 'merge request', prNumber: 2 })).toBe('Merge request !2 merged')
  expect(requestLabel('pull request', null)).toBe('pull request')
})

const summary = (state: FixState, over: Partial<FixSummary> = {}): FixSummary => ({
  id: state, repositoryId: 'r', groupIds: ['V-222609'], title: 't', state, files: 1, prNumber: null, prUrl: null, requestName: 'pull request',
  createdAt: '2026-12-24T10:00:00Z', updatedAt: '2026-12-24T12:00:00Z', createdByName: null, ...over,
})
const open = { status: 'open', reviewedAt: '2026-12-24T09:00:00Z' }
const shown = (fixes: FixSummary[], item = open) => relatedFixes(fixes, item).map((f) => f.state)

test('a rule shows every fix still on its way, and none that was discarded or closed', () => {
  expect(shown((['drafting', 'verifying', 'verified', 'verify_failed', 'failed', 'pr_open', 'closed', 'discarded'] as const).map((s) => summary(s)))).toEqual(['drafting', 'verifying', 'verified', 'verify_failed', 'failed', 'pr_open'])
  expect(shown([summary('verified'), summary('failed', { files: 0 })])).toEqual(['verified'])
  expect(shown([summary('failed', { files: 0 })])).toEqual(['failed'])
})

test('a merged fix shows until the rule is decided again', () => {
  expect(shown([summary('merged')])).toEqual(['merged'])
  expect(shown([summary('merged')], { status: 'open', reviewedAt: '2026-12-24T13:00:00Z' })).toEqual([])
  expect(shown([summary('merged')], { status: 'not_a_finding', reviewedAt: null })).toEqual([])
})

test('a waiting draft takes the place of drafting again; an opened request allows another', () => {
  expect(draftChoice([])).toBe('first')
  expect(draftChoice([summary('merged'), summary('failed', { files: 0 })])).toBe('first')
  expect(draftChoice([summary('pr_open')])).toBe('another')
  expect(draftChoice([summary('verify_failed'), summary('pr_open')])).toBe('none')
})

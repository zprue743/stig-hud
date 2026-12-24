import { expect, test } from 'vitest'
import { fixNextSteps, fixStateLabel, type FixState } from '../app/utils/fixes'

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

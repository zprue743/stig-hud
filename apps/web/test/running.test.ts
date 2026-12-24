// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, expect, test, vi } from 'vitest'
import LiveProgress from '../app/components/LiveProgress.vue'
import { fixStateLabel, fixSteps, type FixProgress, type FixState } from '../app/utils/fixes'
import { elapsed, fixLive, livePercent, scanLive } from '../app/utils/running'

const AT = '2026-12-24T10:00:00.000Z'
const scan = (state: string, phase: string | null = null, counters = {}) => scanLive({ state, phase, counters, createdAt: AT })
const fix = (state: FixState, progress: FixProgress | null = null, prNumber: number | null = null) => ({ state, progress, prNumber, requestName: 'pull request', updatedAt: AT })

test('a scan is live only while it waits or runs, and counts rules once the plan is known', () => {
  expect(scan('completed', 'record')).toBeNull()
  expect(scan('queued')).toMatchObject({ label: 'Waiting to start', total: null })
  expect(scan('running')).toMatchObject({ label: 'Getting the code', total: null })
  expect(scan('running', 'assess', { planned: 246, answered: 56 })).toMatchObject({ label: 'Assessing rules', done: 56, total: 246 })
  expect(scan('running', 'verify', { planned: 246, answered: 246, assessed: 12 })).toMatchObject({ label: 'Second review', done: 12, total: 246 })
})

test('a fix is live while it is drafted, re-checked or being opened, and not while its request waits to be merged', () => {
  expect(fixLive(fix('drafting', { step: 'queued', startedAt: AT }))).toMatchObject({ label: 'Waiting to start' })
  expect(fixLive(fix('drafting', { step: 'draft', startedAt: AT, doing: 'Reading a.ts' }))).toMatchObject({ label: 'Drafting the change', doing: 'Reading a.ts' })
  expect(fixLive(fix('verifying', { step: 'check', startedAt: AT, planned: 4, answered: 1 }))).toMatchObject({ label: 'Re-checking the change', done: 1, total: 4 })
  expect(fixLive(fix('pr_open'))).toMatchObject({ label: 'Opening the pull request' })
  expect(fixStateLabel(fix('pr_open'))).toBe('Opening the pull request')
  expect(fixLive(fix('pr_open', null, 42))).toBeNull()
  expect(fixLive(fix('verified'))).toBeNull()
  expect(fixSteps(fix('verifying', { step: 'fetch', startedAt: AT })).map((s) => s.state)).toEqual(['done', 'done', 'current', 'pending'])
  expect(fixSteps(fix('drafting', { step: 'queued', startedAt: AT })).map((s) => s.state)).toEqual(['pending', 'pending', 'pending', 'pending'])
})

test('percent and elapsed time read plainly', () => {
  expect(livePercent({ done: 56, total: 246 })).toBe(23)
  expect(livePercent({ done: null, total: null })).toBeNull()
  const t = Date.parse(AT)
  expect([45, 130, 3900].map((s) => elapsed(AT, t + s * 1000))).toEqual(['45 s', '2 min 10 s', '1 h 5 min'])
  expect(elapsed(AT, t - 5000)).toBe('0 s')
})

afterEach(() => { vi.useRealTimers() })
test('the indicator shows the count and bar, and its clock moves by itself', async () => {
  vi.useFakeTimers({ now: Date.parse(AT) + 5000 })
  const w = mount(LiveProgress, { props: { live: { label: 'Assessing rules', doing: '', done: 56, total: 246, startedAt: AT } } })
  await w.vm.$nextTick()
  expect(w.text()).toContain('56 of 246 rules')
  expect(w.text()).toContain('5 s')
  expect(w.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('23')
  await vi.advanceTimersByTimeAsync(3000)
  expect(w.text()).toContain('8 s')
  await w.setProps({ live: { label: 'Getting the code', doing: '', done: null, total: null, startedAt: AT } })
  expect(w.get('[role="progressbar"]').attributes('data-state')).toBe('indeterminate')
  w.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

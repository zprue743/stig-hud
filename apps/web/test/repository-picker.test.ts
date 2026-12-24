import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { useRepositoryPicker, type RemoteList } from '../app/composables/useRepositoryPicker'

const remote = (fullPath: string) => ({ externalId: fullPath, fullPath, defaultBranch: 'main', private: true, connected: false })
const list = (paths: string[], truncated = false): RemoteList => ({ repositories: paths.map(remote), truncated })
const scope = effectScope()
const picker = (read: (id: string, q?: string) => Promise<RemoteList>) => scope.run(() => useRepositoryPicker(read, (e) => (e as Error).message))!
const paths = (p: ReturnType<typeof picker>) => p.matches.value.map((r) => r.fullPath)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('narrows the list on each keystroke without asking the code host again', async () => {
  const read = vi.fn(async () => list(['acme/payments-api', 'acme/site', 'acme/Paylink']))
  const p = picker(read)
  await p.open('h', true)
  p.search.value = 'pay'
  expect(paths(p)).toEqual(['acme/payments-api', 'acme/Paylink'])
  p.search.value = 'payl '
  expect(paths(p)).toEqual(['acme/Paylink'])
  p.search.value = ''
  expect(paths(p)).toHaveLength(3)
  await vi.runAllTimersAsync()
  expect(read).toHaveBeenCalledTimes(1)
})

it('asks the host once after a pause when the list was cut short', async () => {
  const read = vi.fn(async (_id: string, q?: string) => (q ? list(['acme/api', 'zeta/api']) : list(['acme/api', 'acme/site'], true)))
  const p = picker(read)
  await p.open('h', true)
  for (const typed of ['a', 'ap', 'api']) { p.search.value = typed; await vi.advanceTimersByTimeAsync(100) }
  expect(paths(p)).toEqual(['acme/api'])
  await vi.advanceTimersByTimeAsync(300)
  expect(paths(p)).toEqual(['acme/api', 'zeta/api'])
  expect(read.mock.calls).toEqual([['h', undefined], ['h', 'api']])
})

it('does not ask a host that cannot search', async () => {
  const read = vi.fn(async () => list(['acme/api'], true))
  const p = picker(read)
  await p.open('h', false)
  p.search.value = 'zeta'
  await vi.runAllTimersAsync()
  expect(read).toHaveBeenCalledTimes(1)
})

it('searches for what was typed while the list was still loading', async () => {
  const read = vi.fn(async (_id: string, q?: string) => {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    return q ? list(['zeta/api']) : list(['acme/site'], true)
  })
  const p = picker(read)
  void p.open('h', true)
  p.search.value = 'api'
  await vi.runAllTimersAsync()
  expect(paths(p)).toEqual(['zeta/api'])
})

it('ignores an answer that arrives after a newer question', async () => {
  const wait: Record<string, number> = { slow: 1000, fast: 10 }
  const p = picker(async (_id, q) => {
    if (!q) return list(['acme/site'], true)
    await new Promise((resolve) => setTimeout(resolve, wait[q]))
    return list([`zeta/${q}`])
  })
  await p.open('h', true)
  p.search.value = 'slow'
  await vi.advanceTimersByTimeAsync(350)
  p.search.value = 'fast'
  await vi.runAllTimersAsync()
  expect(paths(p)).toEqual(['zeta/fast'])
  expect(p.loading.value).toBe(false)
})

it('drops the list of a connection that was closed, and reports a failure', async () => {
  const p = picker(async (id) => {
    await new Promise((resolve) => setTimeout(resolve, id === 'a' ? 1000 : 10))
    if (id === 'b') throw new Error('The host did not answer.')
    return list(['acme/site'])
  })
  void p.open('a', true)
  void p.open('b', true)
  await vi.runAllTimersAsync()
  expect(paths(p)).toEqual([])
  expect(p.error.value).toBe('The host did not answer.')
})

// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import type { Severity, Status } from '@astra/core'
import { afterEach, expect, test, vi } from 'vitest'
import RuleStrip from '../../app/components/RuleStrip.vue'

const statuses: Status[] = ['not_reviewed', 'not_applicable', 'not_a_finding', 'open']
const severities: Severity[] = ['low', 'medium', 'high']
const items = Array.from({ length: 286 }, (_, i) => ({
  groupId: `V-${222900 - i}`, status: statuses[i % 4]!, severity: severities[i % 3]!, title: `Requirement ${i}`, stateLine: `State of ${i}`,
}))
const strip = (extra: Record<string, unknown> = {}) => mount(RuleStrip, { props: { items, base: '/repos/r1', ...extra }, attachTo: document.body })
enableAutoUnmount(afterEach)
afterEach(() => { vi.useRealTimers() })

test('renders one linked cell per rule, named by rule and status', () => {
  const w = strip()
  const cells = w.findAll('a[data-cell]')
  expect(cells).toHaveLength(286)
  const first = cells.find((c) => c.attributes('href') === '/repos/r1/checklist/V-222900')!
  expect(first.attributes('aria-label')).toBe('V-222900, Not reviewed')
  expect(first.attributes('data-status')).toBe('not_reviewed')
  // An anchor with an address is a link by itself; any role written on it would only change that.
  expect(first.attributes('role')).toBeUndefined()
})

test('cells are grouped by category and ordered Open, Not a finding, Not applicable, Not reviewed, then by rule ID', () => {
  const w = strip()
  const rows = w.findAll('[data-severity-row]')
  expect(rows.map((r) => r.attributes('data-severity-row'))).toEqual(['high', 'medium', 'low'])
  for (const row of rows) {
    const cells = row.findAll('a[data-cell]').map((c) => ({ status: c.attributes('data-status')!, id: c.attributes('aria-label')!.split(',')[0]! }))
    const rank = ['open', 'not_a_finding', 'not_applicable', 'not_reviewed']
    const sorted = [...cells].sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status) || a.id.localeCompare(b.id))
    expect(cells).toEqual(sorted)
    expect(cells.length).toBeGreaterThan(90)
  }
  expect(rows[0]!.text()).toContain('CAT I')
  expect(rows[0]!.text()).toMatch(/\d+ open of \d+/)
})

test('only one cell is a tab stop and the arrow keys move focus between cells', async () => {
  const w = strip()
  const cells = w.findAll('a[data-cell]')
  expect(cells.filter((c) => c.attributes('tabindex') === '0')).toHaveLength(1)
  expect(cells[0]!.attributes('tabindex')).toBe('0')
  ;(cells[0]!.element as HTMLElement).focus()
  await cells[0]!.trigger('keydown', { key: 'ArrowRight' })
  expect(document.activeElement).toBe(cells[1]!.element)
  expect(w.findAll('a[data-cell][tabindex="0"]').map((c) => c.element)).toEqual([cells[1]!.element])
  await cells[1]!.trigger('keydown', { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(cells[0]!.element)
  await cells[0]!.trigger('keydown', { key: 'End' })
  expect(document.activeElement).toBe(cells[285]!.element)
  await cells[285]!.trigger('keydown', { key: 'ArrowRight' })
  expect(document.activeElement).toBe(cells[285]!.element)
})

test('focusing a cell shows a card with that rule\'s title, state and a link to it', async () => {
  vi.useFakeTimers()
  const w = strip()
  const cell = w.findAll('a[data-cell]')[0]!
  const label = cell.attributes('aria-label')!.split(',')[0]!
  const it = items.find((i) => i.groupId === label)!
  ;(cell.element as HTMLElement).focus()
  await cell.trigger('focus')
  await vi.advanceTimersByTimeAsync(400)
  const card = document.body.querySelector('[data-rule-card]')!
  expect(card).not.toBeNull()
  expect(card.textContent).toContain(it.title)
  expect(card.textContent).toContain(it.stateLine)
  expect(card.textContent).toContain(label)
  expect(card.querySelector('a')!.getAttribute('href')).toBe(`/repos/r1/checklist/${label}`)
})

test('the legend links to the checklist filtered by each status', () => {
  const w = strip()
  const links = w.findAll('[data-legend] a').map((a) => [a.text(), a.attributes('href')])
  expect(links).toEqual([
    ['Open', '/repos/r1/checklist?status=open'], ['Not a finding', '/repos/r1/checklist?status=not_a_finding'],
    ['Not applicable', '/repos/r1/checklist?status=not_applicable'], ['Not reviewed', '/repos/r1/checklist?status=not_reviewed'],
  ])
})

test('a plain click asks the page to navigate instead of reloading', async () => {
  const w = strip()
  await w.findAll('a[data-cell]')[2]!.trigger('click')
  expect(w.emitted('navigate')![0]![0]).toMatch(/^\/repos\/r1\/checklist\/V-/)
  await w.findAll('a[data-cell]')[3]!.trigger('keydown', { key: 'Enter' })
  expect(w.emitted('navigate')).toHaveLength(2)
})

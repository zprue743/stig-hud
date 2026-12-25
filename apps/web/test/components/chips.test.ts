// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, test } from 'vitest'
import CatBadge from '../../app/components/CatBadge.vue'
import StatusChip from '../../app/components/StatusChip.vue'
import TextDiff from '../../app/components/TextDiff.vue'

test('StatusChip shows the status in words with a distinct hook per status', () => {
  const texts = (['not_reviewed', 'open', 'not_a_finding', 'not_applicable'] as const).map((status) => {
    const w = mount(StatusChip, { props: { status } })
    expect(w.attributes('data-status')).toBe(status)
    return w.text()
  })
  expect(texts).toEqual(['Not reviewed', 'Open', 'Not a finding', 'Not applicable'])
})
test('CatBadge names the category', () => {
  expect(mount(CatBadge, { props: { severity: 'high' } }).text()).toBe('CAT I')
  expect(mount(CatBadge, { props: { severity: 'medium' } }).text()).toBe('CAT II')
  const low = mount(CatBadge, { props: { severity: 'low' } })
  expect(low.text()).toBe('CAT III')
  expect(low.attributes('data-severity')).toBe('low')
})
test('TextDiff marks added and removed lines', () => {
  const w = mount(TextDiff, { props: { from: 'keep\nold line\n', to: 'keep\nnew line\n' } })
  const lines = (change: string) => w.findAll(`[data-change="${change}"] [data-part="text"]`).map((n) => n.text())
  expect(lines('removed')).toEqual(['old line'])
  expect(lines('added')).toEqual(['new line'])
  expect(lines('unchanged')).toEqual(['keep'])
})
test('TextDiff says so when nothing changed', () => {
  expect(mount(TextDiff, { props: { from: 'a', to: 'a' } }).text()).toContain('No change')
})

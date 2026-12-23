// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, test } from 'vitest'
import EvidenceCode from '../../app/components/EvidenceCode.vue'

enableAutoUnmount(afterEach)
const code = 'const a = 1\nif (a) {\n  login(user)\n}'

test('numbers the lines from the start line', () => {
  const w = mount(EvidenceCode, { props: { path: 'src/auth.ts', startLine: 41, code } })
  expect(w.findAll('[data-line]').map((l) => l.attributes('data-line'))).toEqual(['41', '42', '43', '44'])
  expect(w.findAll('.num').map((n) => n.text())).toEqual(['41', '42', '43', '44'])
})

test('keeps each line of code exactly, indentation included', () => {
  const w = mount(EvidenceCode, { props: { path: 'src/auth.ts', startLine: 41, code } })
  expect(w.findAll('.src').map((n) => n.element.textContent)).toEqual(['const a = 1', 'if (a) {', '  login(user)', '}'])
})

test('marks every line as quoted when no range is given', () => {
  const w = mount(EvidenceCode, { props: { path: 'src/auth.ts', startLine: 41, code } })
  expect(w.findAll('[data-quoted]')).toHaveLength(4)
})

test('marks only the quoted lines when the code carries lines around them', () => {
  const w = mount(EvidenceCode, { props: { path: 'src/auth.ts', startLine: 41, code, quoted: { start: 42, end: 43 } } })
  expect(w.findAll('[data-quoted]').map((l) => l.attributes('data-line'))).toEqual(['42', '43'])
})

test('names the file and the lines, with one number for a single line', () => {
  expect(mount(EvidenceCode, { props: { path: 'src/auth.ts', startLine: 41, code } }).find('.where').text()).toBe('src/auth.ts, lines 41 to 44')
  expect(mount(EvidenceCode, { props: { path: 'src/auth.ts', startLine: 7, code: 'x()' } }).find('.where').text()).toBe('src/auth.ts, line 7')
})

test('shows the short commit when one is given', () => {
  const w = mount(EvidenceCode, { props: { path: 'a.ts', startLine: 1, code: 'x', commitSha: '0123456789abcdef0123456789abcdef01234567' } })
  expect(w.find('.commit').text()).toBe('at 0123456')
})

test('a quoted line is marked by more than color: it is named for screen readers', () => {
  const w = mount(EvidenceCode, { props: { path: 'a.ts', startLine: 1, code: 'a\nb', quoted: { start: 2, end: 2 } } })
  expect(w.find('[data-line="2"] .visually-hidden').text()).toBe('Quoted line')
  expect(w.find('[data-line="1"] .visually-hidden').exists()).toBe(false)
})

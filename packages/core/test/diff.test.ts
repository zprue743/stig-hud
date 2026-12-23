import { expect, test } from 'vitest'
import { contentHash, diffBenchmarks, type ParsedRule } from '../src/index'

function rule(groupId: string, o: Partial<ParsedRule> = {}): ParsedRule {
  const base = {
    groupId,
    ruleId: `S${groupId}r1_rule`,
    stigId: `APSC-${groupId}`,
    severity: 'medium' as const,
    title: `Title ${groupId}`,
    discussion: 'd',
    checkText: 'c',
    fixText: 'f',
    ccis: [],
    legacyIds: [],
    ...o,
  }
  return { ...base, contentHash: o.contentHash ?? contentHash(base) }
}

test('identical lists are all unchanged', () => {
  const d = diffBenchmarks([rule('V-1'), rule('V-2')], [rule('V-1'), rule('V-2')])
  expect(d).toEqual({ unchanged: ['V-1', 'V-2'], changed: [], added: [], removed: [], renumbered: [] })
})
test('a changed check text is reported with its field', () => {
  const d = diffBenchmarks([rule('V-1')], [rule('V-1', { checkText: 'new check' })])
  expect(d.unchanged).toEqual([])
  expect(d.changed).toHaveLength(1)
  expect(d.changed[0]!.fields).toEqual(['checkText'])
  expect(d.changed[0]!.from.checkText).toBe('c')
  expect(d.changed[0]!.to.checkText).toBe('new check')
})
test('a severity change is reported', () => {
  const d = diffBenchmarks([rule('V-1')], [rule('V-1', { severity: 'high' })])
  expect(d.changed[0]!.fields).toEqual(['severity'])
})
test('whitespace-only changes are unchanged', () => {
  const d = diffBenchmarks([rule('V-1', { discussion: 'a b' })], [rule('V-1', { discussion: 'a\n  b' })])
  expect(d.unchanged).toEqual(['V-1'])
})
test('added and removed rules', () => {
  const d = diffBenchmarks([rule('V-1'), rule('V-2')], [rule('V-1'), rule('V-3')])
  expect(d.added.map((r) => r.groupId)).toEqual(['V-3'])
  expect(d.removed.map((r) => r.groupId)).toEqual(['V-2'])
  expect(d.unchanged).toEqual(['V-1'])
})
test('a renumbered group with the same STIG ID is matched, not added and removed', () => {
  const d = diffBenchmarks([rule('V-1', { stigId: 'APSC-DV-000010', title: 'Same' })], [rule('V-9', { stigId: 'APSC-DV-000010', title: 'Same' })])
  expect(d.added).toEqual([])
  expect(d.removed).toEqual([])
  expect(d.unchanged).toEqual(['V-9'])
})
test('a renumbered group that lists the old ID as legacy is matched', () => {
  const d = diffBenchmarks([rule('V-1', { stigId: 'OLD-1' })], [rule('V-9', { stigId: 'NEW-9', legacyIds: ['SV-5', 'V-1'], title: 'Changed' })])
  expect(d.added).toEqual([])
  expect(d.removed).toEqual([])
  expect(d.changed.map((c) => [c.from.groupId, c.to.groupId, c.fields])).toEqual([['V-1', 'V-9', ['title']]])
})
test('one old rule is never matched to two new rules', () => {
  const d = diffBenchmarks([rule('V-1', { stigId: 'S-1' })], [rule('V-1', { stigId: 'S-1' }), rule('V-2', { stigId: 'S-1' })])
  expect(d.unchanged).toEqual(['V-1'])
  expect(d.added.map((r) => r.groupId)).toEqual(['V-2'])
})

import { expect, test } from 'vitest'
import { contentHash, diffBenchmarks, planUpgrade, type ItemState, type ParsedRule } from '../src/index'

function rule(groupId: string, o: Partial<ParsedRule> = {}): ParsedRule {
  const base = { groupId, ruleId: `S${groupId}r1_rule`, stigId: `APSC-${groupId}`, severity: 'medium' as const, title: `Title ${groupId}`, discussion: 'd', checkText: 'c', fixText: 'f', ccis: [], legacyIds: [], ...o }
  return { ...base, contentHash: contentHash(base) }
}
const item = (groupId: string, p: Partial<ItemState> = {}): ItemState => ({
  groupId, status: 'not_a_finding', findingDetails: 'fd', comments: 'c', severityOverride: null, overrideJustification: '', needsRereview: false, ...p,
})
const byId = (items: ItemState[]) => Object.fromEntries(items.map((i) => [i.groupId, i]))

test('an unchanged rule keeps status and text and is not flagged', () => {
  const p = planUpgrade([item('V-1')], diffBenchmarks([rule('V-1')], [rule('V-1')]))
  expect(p.items).toEqual([item('V-1')])
  expect(p).toMatchObject({ carried: 1, flagged: [], added: [], removed: [] })
})

test('a changed rule keeps status and text and is flagged for re-review', () => {
  const p = planUpgrade([item('V-1', { status: 'open' })], diffBenchmarks([rule('V-1')], [rule('V-1', { checkText: 'new' })]))
  expect(p.items).toEqual([item('V-1', { status: 'open', needsRereview: true })])
  expect(p.flagged).toEqual(['V-1'])
})

test('a changed rule that nobody has reviewed is not flagged', () => {
  const p = planUpgrade([item('V-1', { status: 'not_reviewed', findingDetails: '', comments: '' })], diffBenchmarks([rule('V-1')], [rule('V-1', { checkText: 'new' })]))
  expect(p.items[0]!.needsRereview).toBe(false)
  expect(p.flagged).toEqual([])
})

test('an added rule starts not reviewed and a removed rule is left out', () => {
  const p = planUpgrade([item('V-1'), item('V-2')], diffBenchmarks([rule('V-1'), rule('V-2')], [rule('V-1'), rule('V-3')]))
  expect(byId(p.items)['V-3']).toEqual({ groupId: 'V-3', status: 'not_reviewed', findingDetails: '', comments: '', severityOverride: null, overrideJustification: '', needsRereview: false })
  expect(byId(p.items)['V-2']).toBeUndefined()
  expect(p).toMatchObject({ carried: 1, added: ['V-3'], removed: ['V-2'] })
})

test('a rule whose group ID changed carries its state to the new group ID', () => {
  const same = planUpgrade([item('V-1', { status: 'open' })], diffBenchmarks([rule('V-1', { stigId: 'X-1' })], [rule('V-9', { stigId: 'X-1', title: 'Title V-1' })]))
  expect(same.items).toEqual([item('V-9', { status: 'open' })])
  const changed = planUpgrade([item('V-1')], diffBenchmarks([rule('V-1', { stigId: 'X-1' })], [rule('V-9', { stigId: 'X-1', checkText: 'new' })]))
  expect(changed.items).toEqual([item('V-9', { needsRereview: true })])
  expect(changed.flagged).toEqual(['V-9'])
})

test('an item that was already flagged stays flagged', () => {
  const p = planUpgrade([item('V-1', { needsRereview: true })], diffBenchmarks([rule('V-1')], [rule('V-1')]))
  expect(p.items[0]!.needsRereview).toBe(true)
})

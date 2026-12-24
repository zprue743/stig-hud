import { expect, test } from 'vitest'
import { categoryPicks, togglePicks } from '../app/utils/rule-picks'

const rules = [
  { groupId: 'V-1', severity: 'high' as const },
  { groupId: 'V-2', severity: 'high' as const },
  { groupId: 'V-3', severity: 'medium' as const },
  { groupId: 'V-4', severity: 'low' as const },
]

test('each category reports its rules and how many are selected, most serious first', () => {
  const groups = categoryPicks(rules, new Set(['V-1', 'V-3']))
  expect(groups.map((g) => [g.severity, g.label, g.ids, g.selected, g.all])).toEqual([
    ['high', 'CAT I', ['V-1', 'V-2'], 1, false],
    ['medium', 'CAT II', ['V-3'], 1, true],
    ['low', 'CAT III', ['V-4'], 0, false],
  ])
})

test('a category with no rules to scan is left out', () => {
  expect(categoryPicks(rules.filter((r) => r.severity !== 'low'), new Set()).map((g) => g.severity)).toEqual(['high', 'medium'])
})

test('choosing a category adds all of it and keeps what was already selected', () => {
  expect([...togglePicks(new Set(['V-1', 'V-4']), ['V-1', 'V-2'])].sort()).toEqual(['V-1', 'V-2', 'V-4'])
})

test('choosing a category that is already complete takes just that category away', () => {
  expect([...togglePicks(new Set(['V-1', 'V-2', 'V-4']), ['V-1', 'V-2'])]).toEqual(['V-4'])
})

test('the selection given in is never changed in place', () => {
  const before = new Set(['V-1'])
  togglePicks(before, ['V-1', 'V-2'])
  expect([...before]).toEqual(['V-1'])
})

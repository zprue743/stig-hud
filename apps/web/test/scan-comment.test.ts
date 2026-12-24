import { expect, test } from 'vitest'
import { scanComment } from '../server/repos/triggers'

const row = (n: number, severity: 'high' | 'medium' | 'low') => ({
  rule: { groupId: `V-${222000 + n}`, severity, title: `Rule ${n}` },
  assessment: { groupId: `V-${222000 + n}`, status: 'open' as const, confidence: 'high' as const, findingDetails: '', citations: [], comments: '' },
})

test('a long pull request comment lists the most serious rules first and counts the rest', () => {
  const rows = [...Array.from({ length: 70 }, (_, i) => row(i, 'medium')), row(900, 'high')]
  const text = scanComment('abcdef1234', rows as never, 'pull request')
  expect(text).toContain('71 rules would become Open')
  const listed = text.split('\n').filter((l) => l.startsWith('- '))
  expect(listed).toHaveLength(50)
  expect(listed[0]).toContain('V-222900')
  expect(text).toContain('and 21 more.')
})

test('a short pull request comment lists every rule and says nothing of more', () => {
  const text = scanComment('abcdef1234', [row(1, 'low'), row(2, 'high')] as never, 'merge request')
  expect(text.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(2)
  expect(text).not.toContain('more.')
})

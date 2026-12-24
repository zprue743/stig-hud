import { describe, expect, it, test } from 'vitest'
import { quietMinutes, scanProgress, rawTokens, tokenBreakdown, tokensPerRule, type ScanRow } from '../app/utils/scans'

const scan = (tokensUsed: number, counters: ScanRow['counters'], state = 'completed') => ({ tokensUsed, counters, state }) as ScanRow

test('the cost of a rule is taken from earlier scans of the repository, the middle one when there are several', () => {
  expect(tokensPerRule([])).toBeNull()
  expect(tokensPerRule([scan(200_000, { open: 10, notAFinding: 25, notApplicable: 5 })])).toBe(5000)
  expect(tokensPerRule([
    scan(200_000, { open: 10, notAFinding: 25, notApplicable: 5 }),
    scan(90_000, { open: 10 }),
    scan(60_000, { notAFinding: 20 }),
  ])).toBe(5000)
})

test('scans that settled too few rules, failed or are still running say nothing about cost', () => {
  expect(tokensPerRule([scan(50_000, { open: 2 })])).toBeNull()
  expect(tokensPerRule([scan(50_000, { open: 20 }, 'failed'), scan(50_000, { open: 20 }, 'running')])).toBeNull()
  expect(tokensPerRule([scan(0, { open: 20 })])).toBeNull()
})

test('the breakdown names each phase that used tokens and how much of the input was cached', () => {
  expect(tokenBreakdown(undefined)).toBeNull()
  expect(tokenBreakdown({ profile: 12_000, assess: 180_000, verify: 0, input: 185_000, cachedInput: 140_000, output: 7000, reasoning: 0 }))
    .toBe('Reading the system 12k, assessing rules 180k. Of 185k tokens sent to the model, 140k were a repeat of earlier steps that the provider had cached. The model wrote 7,000.')
  expect(tokenBreakdown({ profile: 0, assess: 5000, verify: 800, input: 5000, cachedInput: 0, output: 800, reasoning: 300 }))
    .toBe('Assessing rules 5,000, second review 800. The model was sent 5,000 tokens and wrote 800, 300 of them reasoning.')
})

test('a running scan counts as quiet after two minutes with no activity', () => {
  const now = Date.parse('2026-12-24T03:30:00Z')
  expect(quietMinutes(undefined, now)).toBeNull()
  expect(quietMinutes('2026-12-24T03:28:30Z', now)).toBeNull()
  expect(quietMinutes('2026-12-24T03:28:00Z', now)).toBe(2)
  expect(quietMinutes('2026-12-24T03:24:26Z', now)).toBe(5)
})

test('the raw total is shown beside the counted one only when caching made them differ', () => {
  const d = { profile: 0, assess: 1000, verify: 0, input: 900, cachedInput: 800, output: 100, reasoning: 0 }
  expect(rawTokens(d, 400)).toBe(1000)
  expect(rawTokens({ ...d, cachedInput: 0 }, 1000)).toBeNull()
  expect(rawTokens(undefined, 400)).toBeNull()
})

describe('scanProgress', () => {
  it('is null until the scan knows how many rules it will read', () => {
    expect(scanProgress({})).toBeNull()
    expect(scanProgress({ planned: 0, answered: 0 })).toBeNull()
  })
  it('is the share of planned rules answered, as a whole percent', () => {
    expect(scanProgress({ planned: 246, answered: 56 })).toBe(23)
    expect(scanProgress({ planned: 10, assessed: 3 })).toBe(30)
  })
  it('never passes 100', () => {
    expect(scanProgress({ planned: 4, answered: 9 })).toBe(100)
  })
})

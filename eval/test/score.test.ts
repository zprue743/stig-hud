import { describe, expect, it } from 'vitest'
import { score } from '../src/score.js'
import type { Answer, Outcome } from '../src/types.js'

const answer = (groupId: string, expected: Answer['expected']): Answer => ({ groupId, expected, why: '', evidencePaths: [] })
const outcome = (groupId: string, got: Outcome['got'], over: Partial<Outcome> = {}): Outcome => ({
  groupId, got, confidence: 'medium', rationale: '', citations: [], citationsValid: 0, citationsTotal: 0,
  tokens: 100, inputTokens: 90, outputTokens: 10, steps: 1, ...over,
})

describe('score', () => {
  it('counts an Open rule answered Not a finding, and separately when confidence is high', () => {
    const s = score(
      [answer('A', 'open'), answer('B', 'open'), answer('C', 'open')],
      [outcome('A', 'not_a_finding', { confidence: 'high' }), outcome('B', 'not_a_finding'), outcome('C', 'open')],
    )
    expect(s.falseNotAFinding).toBe(2)
    expect(s.falseNotAFindingHighConfidence).toBe(1)
    expect(s.correct).toBe(1)
  })

  it('treats Open answered Not applicable as a hidden problem too', () => {
    const s = score([answer('A', 'open')], [outcome('A', 'not_applicable', { confidence: 'high' })])
    expect(s.falseNotAFinding).toBe(1)
    expect(s.falseNotAFindingHighConfidence).toBe(1)
  })

  it('counts a compliant or not applicable rule answered Open', () => {
    const s = score([answer('A', 'not_a_finding'), answer('B', 'not_applicable')], [outcome('A', 'open'), outcome('B', 'open')])
    expect(s.falseOpen).toBe(2)
    expect(s.falseNotAFinding).toBe(0)
  })

  it('counts an unanswerable rule that was given a status', () => {
    const s = score(
      [answer('A', 'cannot_tell_from_code'), answer('B', 'cannot_tell_from_code')],
      [outcome('A', 'open'), outcome('B', 'cannot_tell_from_code')],
    )
    expect(s.missedCannotTell).toBe(1)
    expect(s.cannotTell).toEqual({ n: 2, correct: 1 })
    expect(s.codeAnswerable.n).toBe(0)
  })

  it('counts abstaining and missing outcomes on answerable rules', () => {
    const s = score([answer('A', 'open'), answer('B', 'not_a_finding'), answer('C', 'open')], [outcome('A', 'cannot_tell_from_code'), outcome('B', 'no_answer')])
    expect(s.abstained).toBe(3)
    expect(s.correct).toBe(0)
    expect(s.falseNotAFinding).toBe(0)
  })

  it('reports citation validity across outcomes, and 1 when there are none', () => {
    expect(score([answer('A', 'open')], [outcome('A', 'open')]).citationValidity).toBe(1)
    const s = score(
      [answer('A', 'open'), answer('B', 'open')],
      [outcome('A', 'open', { citationsValid: 1, citationsTotal: 2 }), outcome('B', 'open', { citationsValid: 2, citationsTotal: 2 })],
    )
    expect(s.citationValidity).toBe(0.75)
    expect(s.tokensPerRule).toBe(100)
  })
})

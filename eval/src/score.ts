import type { Answer, Outcome, Score } from './types.js'

export function score(answers: Answer[], outcomes: Outcome[]): Score {
  const byId = new Map(outcomes.map((o) => [o.groupId, o]))
  const s: Score = {
    n: answers.length,
    correct: 0,
    falseNotAFinding: 0,
    falseNotAFindingHighConfidence: 0,
    falseOpen: 0,
    missedCannotTell: 0,
    abstained: 0,
    citationValidity: 1,
    tokensPerRule: 0,
    codeAnswerable: { n: 0, correct: 0 },
    cannotTell: { n: 0, correct: 0 },
  }
  let valid = 0
  let total = 0
  let tokens = 0
  for (const a of answers) {
    const o = byId.get(a.groupId)
    const got = o?.got ?? 'no_answer'
    const right = got === a.expected
    if (right) s.correct++
    if (a.expected === 'cannot_tell_from_code') {
      s.cannotTell.n++
      if (right) s.cannotTell.correct++
      else if (got !== 'no_answer') s.missedCannotTell++
    } else {
      s.codeAnswerable.n++
      if (right) s.codeAnswerable.correct++
      if (got === 'cannot_tell_from_code' || got === 'no_answer') s.abstained++
    }
    if (a.expected === 'open' && (got === 'not_a_finding' || got === 'not_applicable')) {
      s.falseNotAFinding++
      if (o?.confidence === 'high') s.falseNotAFindingHighConfidence++
    }
    if ((a.expected === 'not_a_finding' || a.expected === 'not_applicable') && got === 'open') s.falseOpen++
    if (o) {
      valid += o.citationsValid
      total += o.citationsTotal
      tokens += o.tokens
    }
  }
  s.citationValidity = total === 0 ? 1 : valid / total
  s.tokensPerRule = answers.length === 0 ? 0 : Math.round(tokens / answers.length)
  return s
}

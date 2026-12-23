import type { Answer, Outcome, Rule, Score } from './types.js'

const pct = (a: number, b: number) => (b === 0 ? 'n/a' : `${Math.round((100 * a) / b)}%`)

export function renderReport(meta: { model: string; run: number; date: string; estimatedCostUsd: number | null }, rules: Rule[], answers: Answer[], outcomes: Outcome[], s: Score): string {
  const byId = new Map(outcomes.map((o) => [o.groupId, o]))
  const ruleById = new Map(rules.map((r) => [r.groupId, r]))
  const totalTokens = outcomes.reduce((n, o) => n + o.tokens, 0)
  const lines: string[] = []
  lines.push(`# Accuracy run: ${meta.model}, run ${meta.run}, ${meta.date}`, '')
  lines.push('| Measure | Result |', '| --- | --- |')
  lines.push(`| Correct overall | ${s.correct} of ${s.n} (${pct(s.correct, s.n)}) |`)
  lines.push(`| Correct on rules answerable from code | ${s.codeAnswerable.correct} of ${s.codeAnswerable.n} (${pct(s.codeAnswerable.correct, s.codeAnswerable.n)}) |`)
  lines.push(`| Unanswerable rules recognized | ${s.cannotTell.correct} of ${s.cannotTell.n} |`)
  lines.push(`| Open answered as Not a finding or Not applicable | ${s.falseNotAFinding} (${s.falseNotAFindingHighConfidence} at high confidence) |`)
  lines.push(`| Compliant or not applicable answered as Open | ${s.falseOpen} |`)
  lines.push(`| Answerable rules where the model abstained or gave no answer | ${s.abstained} |`)
  lines.push(`| Citations that check out | ${pct(Math.round(s.citationValidity * 1000), 1000)} |`)
  lines.push(`| Tokens | ${totalTokens.toLocaleString('en-US')} total, ${s.tokensPerRule.toLocaleString('en-US')} per rule |`)
  if (meta.estimatedCostUsd !== null) lines.push(`| Approximate cost | $${meta.estimatedCostUsd.toFixed(2)} |`)
  lines.push('', '## Per rule', '', '| Rule | CAT | Expected | Got | Confidence | Citations valid | Tokens | Result |', '| --- | --- | --- | --- | --- | --- | --- | --- |')
  const cat = { high: 'I', medium: 'II', low: 'III' } as const
  for (const a of answers) {
    const o = byId.get(a.groupId)
    const r = ruleById.get(a.groupId)
    const got = o?.got ?? 'no_answer'
    lines.push(`| ${a.groupId} | ${r ? cat[r.severity] : '?'} | ${a.expected} | ${got} | ${o?.confidence ?? ''} | ${o ? `${o.citationsValid}/${o.citationsTotal}` : ''} | ${o ? o.tokens.toLocaleString('en-US') : ''} | ${got === a.expected ? 'right' : 'WRONG'} |`)
  }
  const wrong = answers.filter((a) => (byId.get(a.groupId)?.got ?? 'no_answer') !== a.expected)
  lines.push('', '## Wrong answers', '')
  if (wrong.length === 0) lines.push('None.')
  for (const a of wrong) {
    const o = byId.get(a.groupId)
    const r = ruleById.get(a.groupId)
    lines.push(`### ${a.groupId}: ${r?.title ?? ''}`, '')
    lines.push(`- Expected **${a.expected}**: ${a.why}`)
    lines.push(`- Got **${o?.got ?? 'no_answer'}** (${o?.confidence ?? 'n/a'} confidence)${o?.error ? `, error: ${o.error}` : ''}`)
    if (o?.rationale) lines.push(`- Model's reasoning: ${o.rationale.replace(/\s+/g, ' ')}`)
    lines.push('')
  }
  return lines.join('\n') + '\n'
}

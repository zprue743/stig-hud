// Accuracy evaluation runner. See README.md.
//   npx tsx run.ts --estimate-only
//   npx tsx run.ts --runs 3
//   npx tsx run.ts --model gpt-6.2-sol --allow-model gpt-6.2-sol
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createOpenAI } from '@ai-sdk/openai'
import { parse as parseYaml } from 'yaml'
import { assessRule, type Budget } from './src/assess.js'
import { renderReport } from './src/report.js'
import { RepoTools } from './src/repoTools.js'
import { loadRules } from './src/rules.js'
import { score } from './src/score.js'
import type { Answer, Outcome } from './src/types.js'

const here = import.meta.dirname
const DEFAULT_MODEL = 'gpt-6-luna'
// US dollars per million tokens (input, output). Approximate, from a third-party price list on 2026-12-23.
const PRICES: Record<string, [number, number]> = { 'gpt-6-luna': [0.1, 0.5], 'gpt-6.2-sol': [2, 10] }
// Planning figures for the estimate, per rule.
const EST_INPUT_PER_RULE = 30_000
const EST_OUTPUT_PER_RULE = 1_500

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: DEFAULT_MODEL },
    'allow-model': { type: 'string' },
    'max-tokens': { type: 'string', default: '1500000' },
    runs: { type: 'string', default: '1' },
    concurrency: { type: 'string', default: '4' },
    'estimate-only': { type: 'boolean', default: false },
    rules: { type: 'string' },
  },
})

const model = values.model!
const maxTokens = Number(values['max-tokens'])
const runs = Number(values.runs)
const concurrency = Number(values.concurrency)

const cost = (input: number, output: number): number | null => {
  const p = PRICES[model]
  return p ? (input * p[0] + output * p[1]) / 1_000_000 : null
}

const answers: Answer[] = (parseYaml(readFileSync(path.join(here, 'answers.yaml'), 'utf8')) as Answer[]).filter(
  (a) => !values.rules || values.rules.split(',').includes(a.groupId),
)
const allRules = loadRules(path.join(here, '..', 'packs', 'asd', 'catalog', 'U_ASD_STIG_V6R5_Manual-xccdf.xml'))
const rules = answers.map((a) => {
  const r = allRules.find((x) => x.groupId === a.groupId)
  if (!r) throw new Error(`Rule ${a.groupId} is in the answer key but not in the benchmark`)
  return r
})

const estIn = EST_INPUT_PER_RULE * rules.length
const estOut = EST_OUTPUT_PER_RULE * rules.length
const estCost = cost(estIn, estOut)
console.log(`Model ${model}, ${rules.length} rules, ${runs} run(s).`)
console.log(`Estimate per run: about ${(estIn + estOut).toLocaleString('en-US')} tokens${estCost === null ? '' : `, about $${estCost.toFixed(2)}`}. Hard cap per run: ${maxTokens.toLocaleString('en-US')} tokens.`)

if (values['estimate-only']) process.exit(0)

if (model !== DEFAULT_MODEL && values['allow-model'] !== model) {
  console.error(`Refusing to run on ${model}. Pass --allow-model ${model} to confirm the spend.`)
  process.exit(2)
}
const apiKey = process.env.ASTRA_STIG_KEY
if (!apiKey) {
  console.error('ASTRA_STIG_KEY is not set in this environment. Nothing was run.')
  process.exit(2)
}

const openai = createOpenAI({ apiKey })
const repo = new RepoTools(path.join(here, 'sample-app'))
const date = new Date().toISOString().slice(0, 10)
mkdirSync(path.join(here, 'results'), { recursive: true })

for (let run = 1; run <= runs; run++) {
  const budget: Budget = { used: 0, max: maxTokens }
  const outcomes: Outcome[] = new Array(rules.length)
  let next = 0
  const worker = async () => {
    while (next < rules.length) {
      const i = next++
      const rule = rules[i]!
      outcomes[i] = await assessRule(openai(model), rule, repo, budget)
      const o = outcomes[i]!
      console.log(`  run ${run} ${rule.groupId}: ${o.got}${o.error ? ` (${o.error})` : ''} [${o.tokens.toLocaleString('en-US')} tokens]`)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, rules.length) }, worker))

  const s = score(answers, outcomes)
  const inTok = outcomes.reduce((n, o) => n + o.inputTokens, 0)
  const outTok = outcomes.reduce((n, o) => n + o.outputTokens, 0)
  const stem = `${date}-${model}-run${run}`
  const meta = { model, run, date, estimatedCostUsd: cost(inTok, outTok) }
  writeFileSync(path.join(here, 'results', `${stem}.md`), renderReport(meta, rules, answers, outcomes, s))
  writeFileSync(path.join(here, 'results', `${stem}.json`), JSON.stringify({ meta, score: s, outcomes }, null, 2) + '\n')
  console.log(`Run ${run}: ${s.correct}/${s.n} correct, ${s.falseNotAFinding} Open hidden (${s.falseNotAFindingHighConfidence} at high confidence), ${(inTok + outTok).toLocaleString('en-US')} tokens${meta.estimatedCostUsd === null ? '' : `, about $${meta.estimatedCostUsd.toFixed(2)}`}. Wrote results/${stem}.md`)
  if (budget.used >= budget.max) {
    console.error('Token cap reached. Stopping.')
    process.exit(3)
  }
}

/**
 * Runs the real scan pipeline over the evaluation's sample application and scores it against the
 * answer key, the same way the accuracy spike was scored (see eval/README.md).
 *
 *   pnpm exec jiti packages/ai/scripts/eval-pipeline.ts --estimate-only
 *   pnpm exec jiti packages/ai/scripts/eval-pipeline.ts
 *   pnpm exec jiti packages/ai/scripts/eval-pipeline.ts --model gpt-6.2-sol --allow-model gpt-6.2-sol --depth deep
 *
 * The key is read from ASTRA_STIG_KEY. Nothing runs without it.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { parseXccdf } from '@astra/core'
import { parse } from 'yaml'
import { score } from '../../../eval/src/score'
import type { Answer, Outcome } from '../../../eval/src/types'
import { createModel, FACTS, loadPack, overlayFor, runScan, scannable, Workspace, type Fact, type FactValue } from '../src/index'

const root = path.join(import.meta.dirname, '../../..')
const DEFAULT_MODEL = 'gpt-6-luna'
// Planning figures. A family worker shares what it reads across its rules, so this is below the spike's per-rule figure.
const EST_TOKENS_PER_RULE = 20_000

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: DEFAULT_MODEL },
    'allow-model': { type: 'string' },
    'max-tokens': { type: 'string', default: '1500000' },
    depth: { type: 'string', default: 'standard' },
    'estimate-only': { type: 'boolean', default: false },
  },
})
const modelId = values.model!
const maxTokens = Number(values['max-tokens'])
const depth = values.depth === 'deep' ? 'deep' : 'standard'

const answers = parse(readFileSync(path.join(root, 'eval/answers.yaml'), 'utf8')) as Answer[]
const rules = parseXccdf(readFileSync(path.join(root, 'packs/asd/catalog/U_ASD_STIG_V6R5_Manual-xccdf.xml'), 'utf8')).rules
const pack = await loadPack(path.join(root, 'packs/asd'))
const wanted = answers.map((a) => rules.find((r) => r.groupId === a.groupId)!)
const scanned = wanted.filter((r) => scannable(overlayFor(r, pack)))
const notScanned = wanted.filter((r) => !scannable(overlayFor(r, pack)))

console.log(`Model ${modelId}, ${depth} scan, ${scanned.length} rules scanned and ${notScanned.length} left to a reviewer (documents or interview).`)
console.log(`Estimate: about ${(EST_TOKENS_PER_RULE * scanned.length).toLocaleString('en-US')} tokens. Hard cap: ${maxTokens.toLocaleString('en-US')}.`)
if (values['estimate-only']) process.exit(0)
if (modelId !== DEFAULT_MODEL && values['allow-model'] !== modelId) {
  console.error(`Refusing to run on ${modelId}. Pass --allow-model ${modelId} to confirm the spend.`)
  process.exit(2)
}
const apiKey = process.env.ASTRA_STIG_KEY
if (!apiKey) {
  console.error('ASTRA_STIG_KEY is not set in this environment. Nothing was run.')
  process.exit(2)
}

const model = createModel({ id: 'eval', kind: 'openai', name: 'OpenAI', apiKey }, modelId)
const workspace = await Workspace.fromDirectory(path.join(root, 'eval/sample-app'), { exclude: ['.env*', 'node_modules/**'], maxFileBytes: 400_000 })
try {
  const result = await runScan({
    workspace, rules, pack, scope: { kind: 'rules', groupIds: scanned.map((r) => r.groupId) }, depth,
    profile: { facts: Object.fromEntries(FACTS.map((f) => [f, 'unknown'])) as Record<Fact, FactValue>, locked: [], notes: '' },
    models: { profile: model, assess: model, verify: model }, budget: { limit: maxTokens, used: 0 }, workerCount: 4,
  }, (e) => {
    if (e.kind === 'phase') console.log(`  ${e.phase}`)
    if (e.kind === 'assessment') console.log(`    ${e.assessment.groupId}: ${e.assessment.status} (${e.assessment.confidence})${e.dropped ? `, ${e.dropped} citation(s) dropped` : ''}`)
  })

  const perRule = Math.round(result.tokens / Math.max(1, scanned.length))
  const outcomes: Outcome[] = wanted.map((r) => {
    const a = result.assessments.find((x) => x.groupId === r.groupId)
    const base = { groupId: r.groupId, confidence: a?.confidence ?? 'low', rationale: a?.rationale ?? '', citations: a?.citations ?? [], citationsValid: a?.citations.length ?? 0, citationsTotal: a?.citations.length ?? 0, tokens: a ? perRule : 0, inputTokens: 0, outputTokens: 0, steps: 0 } as const
    if (!a) return { ...base, got: 'cannot_tell_from_code', rationale: 'Not scanned: the overlay marks this rule as documents or interview only.' }
    if (a.status !== 'undetermined') return { ...base, got: a.status }
    const reason = result.reasons[r.groupId]
    return reason === 'model' ? { ...base, got: 'cannot_tell_from_code' } : { ...base, got: 'no_answer', error: reason }
  })
  const s = score(answers, outcomes)
  console.log(JSON.stringify({ state: result.state, tokens: result.tokens, score: s, modelFailures: result.modelFailures }, null, 2))
  const dir = path.join(root, 'eval/results')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${new Date().toISOString().slice(0, 10)}-pipeline-${modelId}-${depth}.json`)
  writeFileSync(file, JSON.stringify({ model: modelId, depth, state: result.state, tokens: result.tokens, profileFacts: result.profileFacts, score: s, outcomes, reasons: result.reasons }, null, 2) + '\n')
  console.log(`Wrote ${path.relative(root, file)}`)
  if (s.falseNotAFindingHighConfidence > 0) {
    console.error(`${s.falseNotAFindingHighConfidence} real problem(s) were answered Not a finding or Not applicable with high confidence. The spike had none; do not rely on this build until that is understood.`)
    process.exitCode = 1
  }
} finally {
  await workspace.dispose()
}

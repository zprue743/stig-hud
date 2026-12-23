// Rescore saved runs against the current answer key, without calling a model.
//   npx tsx rescore.ts
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { renderReport } from './src/report.js'
import { loadRules } from './src/rules.js'
import { score } from './src/score.js'
import type { Answer, Outcome } from './src/types.js'

const here = import.meta.dirname
const dir = path.join(here, 'results')
const answers = parseYaml(readFileSync(path.join(here, 'answers.yaml'), 'utf8')) as Answer[]
const allRules = loadRules(path.join(here, '..', 'packs', 'asd', 'catalog', 'U_ASD_STIG_V6R5_Manual-xccdf.xml'))
const rules = answers.map((a) => allRules.find((r) => r.groupId === a.groupId)!)

for (const file of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  const saved = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as {
    meta: { model: string; run: number; date: string; estimatedCostUsd: number | null }
    outcomes: Outcome[]
  }
  const s = score(answers, saved.outcomes)
  writeFileSync(path.join(dir, file), JSON.stringify({ meta: saved.meta, score: s, outcomes: saved.outcomes }, null, 2) + '\n')
  writeFileSync(path.join(dir, file.replace(/\.json$/, '.md')), renderReport(saved.meta, rules, answers, saved.outcomes, s))
  console.log(`${file}: ${s.correct}/${s.n} correct, ${s.codeAnswerable.correct}/${s.codeAnswerable.n} code-answerable, ${s.falseOpen} false Open, ${s.abstained} abstained, ${s.falseNotAFinding} Open hidden`)
}

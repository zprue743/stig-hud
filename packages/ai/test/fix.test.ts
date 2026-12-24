import type { ParsedRule } from '@astra/core'
import { MockLanguageModelV4 } from 'ai/test'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { branchName, draftFix, FixEmptyError, pullRequestBody, reviewFix } from '../src/fix'
import { Workspace } from '../src/workspace'

const SAMPLE_APP = path.join(import.meta.dirname, '../../../eval/sample-app')
const rule: ParsedRule = { groupId: 'V-222607', ruleId: 'SV-222607r1_rule', stigId: 'APSC-DV-002540', severity: 'high', title: 'The application must not be vulnerable to SQL Injection.', discussion: 'd', checkText: 'Review the code.', fixText: 'Use parameterized queries.', ccis: [], legacyIds: [] } as unknown as ParsedRule

const usage = { inputTokens: { total: 50, noCache: 50, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } }
let n = 0
const call = (toolName: string, input: unknown) => ({ content: [{ type: 'tool-call' as const, toolCallId: `c${++n}`, toolName, input: JSON.stringify(input) }], finishReason: { unified: 'tool-calls' as const, raw: undefined }, usage, warnings: [] })
const done = () => ({ content: [{ type: 'text' as const, text: 'Done.' }], finishReason: { unified: 'stop' as const, raw: undefined }, usage, warnings: [] })
function scripted(steps: (ReturnType<typeof call> | ReturnType<typeof done>)[]) {
  let i = 0
  const model = new MockLanguageModelV4({ doGenerate: async () => steps[i++] ?? done() })
  return model
}

let ws: Workspace
let existing: string
beforeEach(async () => {
  ws = await Workspace.fromDirectory(SAMPLE_APP, { exclude: ['.env*', '**/secrets/**'], maxFileBytes: 400_000 })
  existing = ws.list().find((f) => f.readable && /\.(js|ts)$/.test(f.path))!.path
})
afterEach(async () => { await ws.dispose() })

const base = () => ({ workspace: ws, rules: [rule], findings: [{ groupId: 'V-222607', findingDetails: 'Queries are built by string concatenation.', citations: [] }], skill: 'Draft a minimal fix.', budget: { limit: 100_000, used: 0 }, sleep: async () => {} })

describe('draftFix', () => {
  it('returns the files the model changed, with what they held before and after', async () => {
    const before = ws.read(existing)
    const model = scripted([
      call('write_file', { path: existing, content: '// fixed\n' }),
      call('write_file', { path: 'test/reports.test.js', content: 'test()\n' }),
      call('submit_fix', { title: 'Parameterize report queries', summary: 'Report queries now use bound parameters.' }),
    ])
    const fix = await draftFix({ ...base(), model })
    expect(fix.title).toBe('Parameterize report queries')
    expect(fix.summary).toBe('Report queries now use bound parameters.')
    expect(fix.changes).toEqual([
      { path: existing, before, after: '// fixed\n' },
      { path: 'test/reports.test.js', before: null, after: 'test()\n' },
    ].sort((a, b) => (a.path < b.path ? -1 : 1)))
    expect(fix.tokens).toBeGreaterThan(0)
  })

  it('fails when the model changes nothing, and passes on what it said', async () => {
    const model = scripted([call('submit_fix', { title: 'No change', summary: 'The finding no longer holds: the query is already parameterized.' })])
    const err = await draftFix({ ...base(), model }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(FixEmptyError)
    expect((err as FixEmptyError).message).toMatch(/already parameterized/)
  })

  it('refuses writes to excluded paths and to CI workflow files, and tells the model', async () => {
    const model = scripted([
      call('write_file', { path: '.env.production', content: 'X=1\n' }),
      call('write_file', { path: '.github/workflows/ci.yml', content: 'on: push\n' }),
      call('write_file', { path: '.gitlab-ci.yml', content: 'stages: []\n' }),
      call('delete_file', { path: '.github/workflows/ci.yml' }),
      call('write_file', { path: existing, content: '// fixed\n' }),
      call('submit_fix', { title: 'T', summary: 'S' }),
    ])
    const fix = await draftFix({ ...base(), model })
    expect(fix.changes.map((c) => c.path)).toEqual([existing])
    const results = model.doGenerateCalls.flatMap((c) => c.prompt).filter((m) => m.role === 'tool').flatMap((m) => m.content).map((p) => JSON.stringify(p))
    expect(results.filter((r) => /error/.test(r) && /pipeline|workflow|exclu/i.test(r)).length).toBeGreaterThanOrEqual(3)
  })

  it('gives the model the finding, the reviewer guidance and the skill', async () => {
    const model = scripted([call('write_file', { path: existing, content: '// x\n' }), call('submit_fix', { title: 'T', summary: 'S' })])
    await draftFix({ ...base(), model, guidance: 'Use the existing db.query helper.' })
    const first = model.doGenerateCalls[0]!
    const text = JSON.stringify(first.prompt)
    expect(text).toContain('Draft a minimal fix.')
    expect(text).toContain('V-222607')
    expect(text).toContain('Queries are built by string concatenation.')
    expect(text).toContain('Use the existing db.query helper.')
  })

  it('uses a title of its own when the model hands none back', async () => {
    const model = scripted([call('write_file', { path: existing, content: '// x\n' })])
    const fix = await draftFix({ ...base(), model })
    expect(fix.title).toBe('Fix V-222607: The application must not be vulnerable to SQL Injection.')
  })
})

describe('reviewFix', () => {
  const answer = { findings: [{ groupId: 'V-222607', addressed: 'yes', reason: 'The query on line 12 now binds its value.', evidenceNeeded: 'A vulnerability scan report.', howToTest: ['Open a report and check it loads.'] }] }
  const says = (text: string) => new MockLanguageModelV4({ doGenerate: async () => ({ ...done(), content: [{ type: 'text' as const, text }] }) })
  const ask = (model: MockLanguageModelV4, budget = { limit: 1000, used: 0 }) => reviewFix({ model, budget, rules: [rule], findings: base().findings, patch: '+ db.query(sql, [id])' })

  it('asks whether the reported problem is gone, from the finding and the change alone', async () => {
    const model = says(JSON.stringify(answer))
    const budget = { limit: 1000, used: 0 }
    expect(await ask(model, budget)).toEqual({ 'V-222607': { addressed: 'yes', reason: 'The query on line 12 now binds its value.', evidenceNeeded: 'A vulnerability scan report.', howToTest: ['Open a report and check it loads.'] } })
    const text = JSON.stringify(model.doGenerateCalls[0]!.prompt)
    expect(text).toContain('Queries are built by string concatenation.')
    expect(text).toContain('+ db.query(sql, [id])')
    expect(budget.used).toBeGreaterThan(0)
  })
  it('gives no answer rather than failing the re-check', async () => {
    expect(await ask(says('not json'))).toEqual({})
    const unused = says(JSON.stringify(answer))
    expect(await ask(unused, { limit: 10, used: 10 })).toEqual({})
    expect(unused.doGenerateCalls).toHaveLength(0)
  })
  it('ignores rules it was not asked about', async () => {
    expect(await ask(says(JSON.stringify({ findings: [{ ...answer.findings[0], groupId: 'V-1' }] })))).toEqual({})
  })
})

describe('branchName', () => {
  it('names the branch after the rule and the title', () => {
    expect(branchName(['V-222607'], 'Parameterize report queries')).toBe('stig/V-222607-parameterize-report-queries')
  })
  it('stays within 80 characters and holds only characters a branch may have', () => {
    const b = branchName(['V-222607', 'V-222608'], 'Fix: use “bound” parameters & escape ../ everything in every single report query across the whole application')
    expect(b.length).toBeLessThanOrEqual(80)
    expect(b).toMatch(/^stig\/V-222607-[a-z0-9-]+[a-z0-9]$/)
  })
  it('falls back to the rule alone when the title has nothing usable', () => {
    expect(branchName(['V-222607'], '***')).toBe('stig/V-222607')
  })
})

describe('pullRequestBody', () => {
  const fix = { summary: 'Report queries now use bound parameters.', changes: [{ path: 'src/reports.js', before: 'a', after: 'b' }] }
  it('starts with the rule IDs and titles, and says what the check found', () => {
    const body = pullRequestBody(fix, [rule], { fixed: ['V-222607'], worse: [] })
    expect(body.startsWith('**V-222607** (CAT I): The application must not be vulnerable to SQL Injection.')).toBe(true)
    expect(body).toContain('Report queries now use bound parameters.')
    expect(body).toMatch(/re-assessed.*V-222607.*Not a finding/s)
    expect(body).toMatch(/does not run code/i)
    expect(body).toMatch(/checklist.*does not change/is)
  })
  it('does not call a fix unconfirmed when code alone cannot settle the rule', () => {
    const body = pullRequestBody(fix, [rule], { fixed: [], worse: [], cannotTell: ['V-222607'], addressed: ['V-222607'] })
    expect(body).toMatch(/reported problem is fixed.*V-222607 cannot be settled from code alone/s)
    expect(body).not.toMatch(/did not confirm/i)
    // Without an answer about the reported problem, it is not claimed to be fixed.
    expect(pullRequestBody(fix, [rule], { fixed: [], worse: [], cannotTell: ['V-222607'] })).not.toMatch(/reported problem is fixed/)
  })
  it('does not claim a fix when the reported problem is still there', () => {
    expect(pullRequestBody(fix, [rule], { fixed: ['V-222607'], worse: [], notAddressed: ['V-222607'] })).toMatch(/did not confirm.*Reported problem still there: V-222607/s)
  })
  it('says plainly when the check did not confirm the fix', () => {
    const body = pullRequestBody(fix, [rule], { fixed: [], worse: ['V-222602'] })
    expect(body).toMatch(/did not confirm/i)
    expect(body).toContain('V-222602')
  })
})

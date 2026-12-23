import path from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { assessRule } from '../src/assess.js'
import { RepoTools } from '../src/repoTools.js'
import type { Rule } from '../src/types.js'

const repo = new RepoTools(path.join(import.meta.dirname, '..', 'sample-app'))
const rule: Rule = { groupId: 'V-1', ruleId: 'SV-1', stigId: 'X-1', severity: 'high', title: 't', discussion: 'd', check: 'c', fix: 'f' }
const usage = { inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 20, text: 20, reasoning: undefined } }
const call = (toolName: string, input: unknown, id: string) => ({
  content: [{ type: 'tool-call' as const, toolCallId: id, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: 'tool-calls' as const, raw: undefined },
  usage,
  warnings: [],
})

function scripted(steps: ReturnType<typeof call>[]) {
  let i = 0
  const prompts: unknown[] = []
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      prompts.push(options.prompt)
      return steps[Math.min(i++, steps.length - 1)]!
    },
  })
  return { model, prompts }
}

describe('assessRule', () => {
  it('runs tools, takes the submitted assessment, checks citations and counts tokens', async () => {
    const { model, prompts } = scripted([
      call('read_file', { path: 'src/auth/passwordPolicy.ts' }, 'c1'),
      call('submit_assessment', {
        status: 'open', confidence: 'high', rationale: 'Minimum is 8.',
        citations: [
          { path: 'src/auth/passwordPolicy.ts', startLine: 6, endLine: 6, quote: 'const MIN_LENGTH = 8' },
          { path: 'src/auth/passwordPolicy.ts', startLine: 1, endLine: 1, quote: 'not in the file' },
        ],
      }, 'c2'),
    ])
    const budget = { used: 0, max: 10_000 }
    const o = await assessRule(model, rule, repo, budget)
    expect(o.got).toBe('open')
    expect(o.confidence).toBe('high')
    expect([o.citationsValid, o.citationsTotal]).toEqual([1, 2])
    expect(o.steps).toBe(2)
    expect(o.tokens).toBe(240)
    expect(budget.used).toBe(240)
    // The second model call saw the file content returned by the tool.
    expect(JSON.stringify(prompts[1])).toContain('MIN_LENGTH')
  })

  it('reports no answer when the model never submits', async () => {
    const { model } = scripted([call('list_files', {}, 'c1')])
    const o = await assessRule(model, rule, repo, { used: 0, max: 1_000_000 })
    expect(o.got).toBe('no_answer')
    expect(o.error).toMatch(/step limit/)
    expect(o.steps).toBeGreaterThan(1)
  })

  it('stops at the token budget and does not start when it is already spent', async () => {
    const { model } = scripted([call('list_files', {}, 'c1')])
    const budget = { used: 0, max: 200 }
    const o = await assessRule(model, rule, repo, budget)
    expect(o.got).toBe('no_answer')
    expect(o.error).toBe('token budget reached')
    expect(o.steps).toBeLessThanOrEqual(2)
    const again = await assessRule(model, rule, repo, budget)
    expect(again.error).toMatch(/before this rule started/)
    expect(again.tokens).toBe(0)
  })

  it('records a provider error without throwing', async () => {
    const model = new MockLanguageModelV4({ doGenerate: async () => { throw new Error('model_not_found') } })
    const o = await assessRule(model, rule, repo, { used: 0, max: 1000 })
    expect(o.got).toBe('no_answer')
    expect(o.error).toContain('model_not_found')
  })
})

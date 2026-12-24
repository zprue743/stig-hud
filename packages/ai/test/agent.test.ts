import { tool } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { runAgent, spend, type AgentEvent, type Budget } from '../src/agent'

const usage = (input = 100, output = 20) => ({ inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: output, text: output, reasoning: 0 } })
const finish = (unified: 'stop' | 'tool-calls' | 'error') => ({ unified, raw: undefined })
let n = 0
const call = (toolName: string, input: unknown) => ({ content: [{ type: 'tool-call' as const, toolCallId: `c${++n}`, toolName, input: JSON.stringify(input) }], finishReason: finish('tool-calls'), usage: usage(), warnings: [] })
const done = (text = 'Finished.') => ({ content: [{ type: 'text' as const, text }], finishReason: finish('stop'), usage: usage(), warnings: [] })
type Step = ReturnType<typeof call> | ReturnType<typeof done> | Error

/** A model that plays back a script, one entry per call. */
function scripted(steps: Step[]) {
  let i = 0
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const step = steps[i++]
      if (!step) throw new Error('script ran out')
      if (step instanceof Error) throw step
      return step
    },
  })
  return { model, calls: () => i, prompts: () => model.doGenerateCalls }
}

const seen: string[] = []
const tools = {
  read_file: tool({ description: 'Read a file.', inputSchema: z.object({ path: z.string() }), execute: async ({ path }) => { seen.push(path); return `1: contents of ${path}\n`.repeat(40) } }),
  record: tool({ description: 'Record a result.', inputSchema: z.object({ status: z.enum(['open', 'not_a_finding']) }), execute: async ({ status }) => `recorded ${status}` }),
}
const base = { system: 'You assess rules.', prompt: 'Assess rule V-1.', tools, sleep: async () => {} }
const budget = (limit = 10_000): Budget => ({ limit, used: 0 })
const rateLimited = () => Object.assign(new Error('Rate limit reached for requests. Authorization: Bearer sk-proj-abc123SECRETxyz789'), { statusCode: 429 })

describe('runAgent', () => {
  it('runs the tools the model calls, then finishes, and counts the tokens', async () => {
    const s = scripted([call('read_file', { path: 'a.ts' }), call('record', { status: 'open' }), done()])
    const b = budget()
    const events: AgentEvent[] = []
    const out = await runAgent({ ...base, model: s.model, budget: b, onEvent: (e) => events.push(e) })
    expect(out).toMatchObject({ stopReason: 'done', tokens: 360 })
    expect(b.used).toBe(360)
    expect(seen).toContain('a.ts')
    expect(events.filter((e) => e.kind === 'tool_call').map((e) => e.name)).toEqual(['read_file', 'record'])
    expect(events.filter((e) => e.kind === 'tool_result')).toHaveLength(2)
    expect(events.at(-1)).toMatchObject({ kind: 'text', summary: 'Finished.' })
  })

  it('shows the model each tool result on the next step', async () => {
    const s = scripted([call('record', { status: 'open' }), done()])
    await runAgent({ ...base, model: s.model, budget: budget() })
    expect(JSON.stringify(s.prompts()[1]!.prompt)).toContain('recorded open')
  })

  it('keeps event summaries to 200 characters', async () => {
    const s = scripted([call('read_file', { path: 'src/' + 'x'.repeat(400) + '.ts' }), done('y'.repeat(900))])
    const events: AgentEvent[] = []
    await runAgent({ ...base, model: s.model, budget: budget(), onEvent: (e) => events.push(e) })
    expect(events.length).toBeGreaterThan(2)
    for (const e of events) expect(e.summary.length).toBeLessThanOrEqual(200)
  })

  it('stops at the token budget without calling the model again', async () => {
    const s = scripted([call('read_file', { path: 'a.ts' }), call('read_file', { path: 'b.ts' }), call('read_file', { path: 'c.ts' }), done()])
    const b = budget(200)
    const out = await runAgent({ ...base, model: s.model, budget: b })
    expect(out.stopReason).toBe('budget')
    expect(s.calls()).toBe(2)
    expect(b.used).toBe(240)
  })

  it('makes no call at all when the shared budget is already spent', async () => {
    const s = scripted([done()])
    const out = await runAgent({ ...base, model: s.model, budget: { limit: 100, used: 100 } })
    expect(out).toMatchObject({ stopReason: 'budget', tokens: 0 })
    expect(s.calls()).toBe(0)
  })

  it('retries once after a rate limit, waiting two seconds', async () => {
    const s = scripted([rateLimited(), done()])
    const waits: number[] = []
    const events: AgentEvent[] = []
    const out = await runAgent({ ...base, model: s.model, budget: budget(), sleep: async (ms) => { waits.push(ms) }, onEvent: (e) => events.push(e) })
    expect(out.stopReason).toBe('done')
    expect(waits).toEqual([2000])
    expect(events.filter((e) => e.kind === 'retry')).toHaveLength(1)
  })

  it('gives up on a call the model does not answer in time, tries once more, then reports it', async () => {
    let calls = 0
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        calls++
        // A provider that accepts the request and never answers: only the abort signal ends the wait.
        return new Promise((_, reject) => options.abortSignal?.addEventListener('abort', () => reject(options.abortSignal!.reason)))
      },
    })
    const events: AgentEvent[] = []
    const out = await runAgent({ ...base, model, budget: budget(), stepTimeoutMs: 20, sleep: async () => {}, onEvent: (e) => events.push(e) })
    expect(calls).toBe(2)
    expect(out.stopReason).toBe('error')
    expect(out.error).toMatch(/did not answer within/)
    expect(events.filter((e) => e.kind === 'retry')).toHaveLength(1)
  })

  it('keeps trying through a network that drops for a moment, waiting longer each time', async () => {
    const dropped = () => new TypeError('fetch failed', { cause: Object.assign(new Error('connect timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) })
    const s = scripted([dropped(), dropped(), dropped(), done()])
    const waits: number[] = []
    const out = await runAgent({ ...base, model: s.model, budget: budget(), sleep: async (ms) => { waits.push(ms) } })
    expect(out.stopReason).toBe('done')
    expect(waits).toEqual([2000, 5000, 15000])
  })

  it('gives up on a network that stays down after the fourth try', async () => {
    const dropped = () => new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ENETUNREACH' }) })
    const s = scripted([dropped(), dropped(), dropped(), dropped(), done()])
    const out = await runAgent({ ...base, model: s.model, budget: budget() })
    expect(out.stopReason).toBe('error')
    expect(s.calls()).toBe(4)
  })

  it('gives up after a second failure, with an error that holds no key', async () => {
    const s = scripted([rateLimited(), rateLimited(), done()])
    const events: AgentEvent[] = []
    const out = await runAgent({ ...base, model: s.model, budget: budget(), onEvent: (e) => events.push(e) })
    expect(out.stopReason).toBe('error')
    expect(out.error).toMatch(/rate limit/i)
    expect(out.status).toBe(429)
    expect(JSON.stringify([out, events])).not.toMatch(/sk-proj|SECRET|Bearer [A-Za-z0-9]/)
    expect(s.calls()).toBe(2)
  })

  it('asks again when the model garbles a tool call, instead of taking it as finished', async () => {
    const garbled = { content: [], finishReason: finish('error'), usage: usage(), warnings: [] }
    const s = scripted([garbled, call('record', { status: 'open' }), done()])
    const out = await runAgent({ ...base, model: s.model, budget: budget() })
    expect(out).toMatchObject({ stopReason: 'done', tokens: 360 })
    expect(s.calls()).toBe(3)

    const twice = scripted([garbled, garbled])
    expect(await runAgent({ ...base, model: twice.model, budget: budget() })).toMatchObject({ stopReason: 'error', tokens: 240, error: expect.stringMatching(/could not be read/) as string })
  })

  it('allows one retry per step, not one per run', async () => {
    const s = scripted([rateLimited(), call('record', { status: 'open' }), rateLimited(), done()])
    const out = await runAgent({ ...base, model: s.model, budget: budget() })
    expect(out.stopReason).toBe('done')
  })

  it('returns tool arguments that fail the schema to the model as an error, and carries on', async () => {
    const s = scripted([call('record', { status: 'maybe' }), call('record', { status: 'open' }), done()])
    const events: AgentEvent[] = []
    const out = await runAgent({ ...base, model: s.model, budget: budget(), onEvent: (e) => events.push(e) })
    expect(out.stopReason).toBe('done')
    expect(out.invalidCalls).toEqual([{ name: 'record', input: { status: 'maybe' } }])
    expect(JSON.stringify(s.prompts()[1]!.prompt)).toMatch(/status|invalid/i)
    expect(events.some((e) => e.kind === 'error' && e.name === 'record')).toBe(true)
  })

  it('tells the model when it calls a tool that does not exist', async () => {
    const s = scripted([call('run_shell', { cmd: 'ls' }), done()])
    const out = await runAgent({ ...base, model: s.model, budget: budget() })
    expect(out.stopReason).toBe('done')
    expect(out.invalidCalls).toHaveLength(1)
  })

  it('stops at the step limit', async () => {
    const s = scripted(Array.from({ length: 10 }, () => call('read_file', { path: 'a.ts' })))
    const out = await runAgent({ ...base, model: s.model, budget: budget(100_000), maxSteps: 3 })
    expect(out.stopReason).toBe('max_steps')
    expect(s.calls()).toBe(3)
  })

  it('stops when aborted, before and during a run', async () => {
    const before = new AbortController()
    before.abort()
    const s1 = scripted([done()])
    expect((await runAgent({ ...base, model: s1.model, budget: budget(), signal: before.signal })).stopReason).toBe('aborted')
    expect(s1.calls()).toBe(0)

    const during = new AbortController()
    const s2 = scripted([call('read_file', { path: 'a.ts' }), done()])
    const out = await runAgent({ ...base, model: s2.model, budget: budget(), signal: during.signal, onEvent: (e) => { if (e.kind === 'tool_result') during.abort() } })
    expect(out.stopReason).toBe('aborted')
    expect(s2.calls()).toBe(1)
  })

  it('stops when a tool says the work is finished', async () => {
    const s = scripted([call('record', { status: 'open' }), call('read_file', { path: 'never.ts' })])
    const out = await runAgent({ ...base, model: s.model, budget: budget(), finished: () => true })
    expect(out.stopReason).toBe('done')
    expect(s.calls()).toBe(1)
  })
})

describe('spend', () => {
  it('counts cached input at a quarter toward the budget and keeps the raw counts apart', () => {
    const budget: Budget = { limit: 1000, used: 10 }
    const spent = spend(budget, { inputTokens: 100, outputTokens: 20, inputTokenDetails: { cacheReadTokens: 80 }, outputTokenDetails: { reasoningTokens: 5 } }, 'assess')
    // 20 fresh input, 80 cached at a quarter, 20 written: the limit follows cost, the breakdown keeps the raw counts.
    expect(spent).toBe(60)
    expect(budget.used).toBe(70)
    expect(budget.detail).toEqual({ profile: 0, assess: 120, verify: 0, input: 100, cachedInput: 80, output: 20, reasoning: 5 })
    spend(budget, { inputTokens: undefined, outputTokens: 7 }, 'verify')
    expect(budget.detail).toMatchObject({ verify: 7, output: 27, input: 100 })
  })
})

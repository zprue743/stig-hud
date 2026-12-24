import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'
import { createModel, listModels, probeProvider, ProviderConfigError, type ProviderConfig } from '../src/providers'

const KEY = 'sk-test-SECRETKEY'
const openai: ProviderConfig = { id: 'p1', kind: 'openai', name: 'OpenAI', apiKey: KEY }

function fakeFetch(body: unknown, status = 200) {
  const calls: { url: string; headers: Record<string, string> }[] = []
  const impl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    calls.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { impl, calls }
}

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
const finish = (unified: 'stop' | 'tool-calls') => ({ unified, raw: undefined })
type Generate = NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>['doGenerate']
const mock = (doGenerate: Generate) => new MockLanguageModelV4({ doGenerate })
const toolCall = { content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'ping', input: '{"word":"ok"}' }], finishReason: finish('tool-calls'), usage, warnings: [] }
const json = { content: [{ type: 'text' as const, text: '{"ok":true}' }], finishReason: finish('stop'), usage, warnings: [] }

describe('createModel', () => {
  it('builds a model for each kind of provider', () => {
    expect(createModel(openai, 'gpt-6-luna').provider).toMatch(/^openai/)
    expect(createModel({ ...openai, kind: 'anthropic' }, 'claude-sonnet-5-6').provider).toMatch(/^anthropic/)
    expect(createModel({ ...openai, kind: 'google' }, 'gemini-3-pro').provider).toMatch(/^google/)
    const local = createModel({ id: 'p2', kind: 'openai_compatible', name: 'Local', baseUrl: 'http://ollama:11434/v1' }, 'qwen3')
    expect(local.modelId).toBe('qwen3')
  })

  it('refuses an OpenAI-compatible provider with no base URL, and a hosted provider with no key', () => {
    expect(() => createModel({ id: 'p', kind: 'openai_compatible', name: 'Local' }, 'm')).toThrow(ProviderConfigError)
    expect(() => createModel({ id: 'p', kind: 'openai', name: 'OpenAI' }, 'm')).toThrow(ProviderConfigError)
    expect(() => createModel({ id: 'p', kind: 'openai_compatible', name: 'Local', baseUrl: 'not a url' }, 'm')).toThrow(ProviderConfigError)
  })
})

describe('listModels', () => {
  it('reads the models an OpenAI key can use', async () => {
    const f = fakeFetch({ data: [{ id: 'gpt-6-luna' }, { id: 'gpt-6.2-sol' }] })
    expect(await listModels(openai, f.impl)).toEqual(['gpt-6-luna', 'gpt-6.2-sol'])
    expect(f.calls[0]!.url).toBe('https://api.openai.com/v1/models')
    expect(f.calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`)
  })

  it('reads an OpenAI-compatible server at its own base URL, with or without a key', async () => {
    const f = fakeFetch({ data: [{ id: 'qwen3' }] })
    expect(await listModels({ id: 'p', kind: 'openai_compatible', name: 'Local', baseUrl: 'http://ollama:11434/v1/' }, f.impl)).toEqual(['qwen3'])
    expect(f.calls[0]!.url).toBe('http://ollama:11434/v1/models')
    expect(f.calls[0]!.headers.authorization).toBeUndefined()
  })

  it('reads Anthropic models', async () => {
    const f = fakeFetch({ data: [{ id: 'claude-sonnet-5-6' }], has_more: false })
    expect(await listModels({ ...openai, kind: 'anthropic' }, f.impl)).toEqual(['claude-sonnet-5-6'])
    expect(f.calls[0]!.url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/models/)
    expect(f.calls[0]!.headers['x-api-key']).toBe(KEY)
    expect(f.calls[0]!.headers['anthropic-version']).toBeTruthy()
  })

  it('reads Google models that can generate content, without the models/ prefix', async () => {
    const f = fakeFetch({ models: [{ name: 'models/gemini-3-pro', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed-1', supportedGenerationMethods: ['embedContent'] }] })
    expect(await listModels({ ...openai, kind: 'google' }, f.impl)).toEqual(['gemini-3-pro'])
    expect(f.calls[0]!.url).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models/)
    expect(f.calls[0]!.url).not.toContain(KEY)
    expect(f.calls[0]!.headers['x-goog-api-key']).toBe(KEY)
  })

  it('fails with the provider\'s message and never the key', async () => {
    const f = fakeFetch({ error: { message: `Incorrect API key provided: ${KEY}` } }, 401)
    const error = await listModels(openai, f.impl).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('401')
    expect((error as Error).message).not.toContain(KEY)
  })

  it('fails on a reply that is not a model list', async () => {
    await expect(listModels(openai, fakeFetch({ hello: 'world' }).impl)).rejects.toThrow(/model list/)
  })
})

describe('probeProvider', () => {
  const models = fakeFetch({ data: [{ id: 'gpt-6-luna' }] })

  it('reports tool calling and structured output when both work', async () => {
    const model = mock(async (options) => (options.responseFormat?.type === 'json' ? json : toolCall))
    expect(await probeProvider(openai, 'gpt-6-luna', { fetchImpl: models.impl, model })).toEqual({ reachable: true, models: ['gpt-6-luna'], toolCalling: true, structuredOutput: true })
  })

  it('reports no structured output when that call fails, and is still reachable', async () => {
    const model = mock(async (options) => {
      if (options.responseFormat?.type === 'json') throw new Error('response_format is not supported')
      return toolCall
    })
    const result = await probeProvider(openai, 'gpt-6-luna', { fetchImpl: models.impl, model })
    expect(result).toMatchObject({ reachable: true, toolCalling: true, structuredOutput: false })
  })

  it('reports no tool calling when the model answers in text instead', async () => {
    const model = mock(async (options) => (options.responseFormat?.type === 'json' ? json : { ...json, content: [{ type: 'text' as const, text: 'pong' }] }))
    expect(await probeProvider(openai, 'gpt-6-luna', { fetchImpl: models.impl, model })).toMatchObject({ reachable: true, toolCalling: false, structuredOutput: true, toolProblem: 'the model answered in text instead of calling the tool' })
  })

  it('says why the tool test failed when the provider refused the call, without the key', async () => {
    const model = mock(async (options) => {
      if (options.responseFormat?.type === 'json') return json
      throw new Error(`Quota exceeded for ${KEY}`)
    })
    const result = await probeProvider(openai, 'gpt-6-luna', { fetchImpl: models.impl, model })
    expect(result).toMatchObject({ reachable: true, toolCalling: false, structuredOutput: true, toolProblem: 'Quota exceeded for [key]' })
  })

  it('reports a cut-off reply as such, for both calls, instead of failing', async () => {
    const model = mock(async () => ({ content: [], finishReason: { unified: 'length' as const, raw: 'MAX_TOKENS' }, usage, warnings: [] }))
    const result = await probeProvider(openai, 'gpt-6-luna', { fetchImpl: models.impl, model })
    expect(result).toMatchObject({ reachable: true, toolCalling: false, structuredOutput: false })
    expect(result.toolProblem).toMatch(/output tokens/)
  })

  it('leaves a Gemini model room to think before it calls the tool', async () => {
    // Answers like the Gemini API: thinking counts toward maxOutputTokens, and a reply that runs out has no parts.
    const THINKING = 1000
    const server = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        if (req.method === 'GET') return res.end(JSON.stringify({ models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }] }))
        const sent = JSON.parse(body) as { generationConfig: { maxOutputTokens: number; responseMimeType?: string } }
        const short = sent.generationConfig.maxOutputTokens <= THINKING
        const part = sent.generationConfig.responseMimeType ? { text: '{"ok":true}' } : { functionCall: { name: 'ping', args: { word: 'ok' } }, thoughtSignature: 'c2ln' }
        res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: short ? [] : [part] }, finishReason: short ? 'MAX_TOKENS' : 'STOP' }], usageMetadata: { promptTokenCount: 20, thoughtsTokenCount: THINKING, totalTokenCount: 1030 } }))
      })
    })
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
    try {
      const google: ProviderConfig = { id: 'g', kind: 'google', name: 'Google', apiKey: KEY, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
      expect(await probeProvider(google, 'gemini-3.8-flash')).toEqual({ reachable: true, models: ['gemini-3.8-flash'], toolCalling: true, structuredOutput: true })
    } finally {
      server.close()
    }
  })

  it('reports unreachable, with an error that does not contain the key', async () => {
    const failing = (async () => { throw new Error(`connect ECONNREFUSED while sending Bearer ${KEY}`) }) as unknown as typeof fetch
    const result = await probeProvider(openai, 'gpt-6-luna', { fetchImpl: failing })
    expect(result.reachable).toBe(false)
    expect(result.models).toEqual([])
    expect(result.toolCalling).toBe(false)
    expect(result.error).toBeTruthy()
    expect(result.error).not.toContain(KEY)
  })

  it('says so when the chosen model is not one the key can use, without calling it', async () => {
    const model = mock(async () => toolCall)
    const result = await probeProvider(openai, 'gpt-6.3-astra', { fetchImpl: models.impl, model })
    expect(result).toMatchObject({ reachable: true, toolCalling: false, structuredOutput: false })
    expect(result.error).toMatch(/gpt-6\.3-astra/)
    expect(model.doGenerateCalls).toHaveLength(0)
  })
})

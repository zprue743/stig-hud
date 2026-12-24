import { describe, expect, it } from 'vitest'
import { isModelRefusal, isTextModel, usableModels, type ProviderConfig } from '../src/providers'

const openai: ProviderConfig = { id: 'p', kind: 'openai', name: 'OpenAI', apiKey: 'sk-test' }
const serve = (ids: string[]) => (async () => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }))) as typeof fetch

describe('usableModels', () => {
  it('keeps the text models an OpenAI key lists and drops the rest', async () => {
    const listed = ['gpt-6-luna', 'gpt-6.2-sol', 'o4-mini', 'text-embedding-3-large', 'whisper-1', 'tts-1-hd', 'gpt-image-2', 'dall-e-3', 'omni-moderation-latest', 'gpt-6-realtime', 'gpt-6-transcribe', 'gpt-6-audio-preview', 'sora-2', 'babbage-002', 'davinci-002']
    expect(await usableModels(openai, serve(listed))).toEqual(['gpt-6-luna', 'gpt-6.2-sol', 'o4-mini'])
  })

  it('never adds a model the key did not list', async () => {
    expect(await usableModels(openai, serve([]))).toEqual([])
  })

  it('drops embedding and image models on an OpenAI-compatible server too, and keeps everything else', async () => {
    const local: ProviderConfig = { id: 'p', kind: 'openai_compatible', name: 'Lab', baseUrl: 'http://vllm:8000/v1' }
    expect(await usableModels(local, serve(['qwen3-coder', 'nomic-embed-text', 'bge-reranker-v2', 'llama-4-70b']))).toEqual(['qwen3-coder', 'llama-4-70b'])
  })

  it('sorts nothing and removes duplicates', async () => {
    expect(await usableModels(openai, serve(['gpt-b', 'gpt-a', 'gpt-b']))).toEqual(['gpt-b', 'gpt-a'])
  })
})

describe('isTextModel', () => {
  it('is true for chat models of every provider', () => {
    for (const id of ['gpt-6-luna', 'claude-sonnet-5-6', 'gemini-3-pro', 'chatgpt-6-latest']) expect(isTextModel(id), id).toBe(true)
  })
})

describe('isTextModel on a Google key', () => {
  it('drops models made for music, images, video, voice, robots and driving a browser', () => {
    for (const id of ['nano-banana-pro-preview', 'gemini-nano-banana-2.1', 'gemini-omni-1.1-flash', 'lyria-3.5', 'lyria-3-clip-preview', 'gemini-robotics-er-2-preview', 'gemini-2.5-computer-use-preview-10-2025', 'deep-research-preview-04-2026', 'antigravity-preview-09-2026', 'gemini-3.8-live', 'gemini-3.5-live-translate-preview']) expect(isTextModel(id), id).toBe(false)
  })

  it('keeps the general models', () => {
    for (const id of ['gemini-4-helium', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'qwen3-omni-30b', 'olive-7b']) expect(isTextModel(id), id).toBe(true)
  })
})

describe('isModelRefusal', () => {
  it('recognises a provider saying the key may not use the model', () => {
    const refusals = [
      Object.assign(new Error('The model `gpt-6.3-astra` does not exist or you do not have access to it.'), { statusCode: 404 }),
      Object.assign(new Error('Project `proj_1` does not have access to model `gpt-6.2-sol`'), { statusCode: 403 }),
      Object.assign(new Error('whatever'), { statusCode: 404, data: { error: { code: 'model_not_found' } } }),
      Object.assign(new Error('model: claude-x'), { statusCode: 404, data: { type: 'error', error: { type: 'not_found_error' } } }),
      new Error('This model is not permitted for this project.'),
    ]
    for (const e of refusals) expect(isModelRefusal(e), e.message).toBe(true)
  })

  it('does not mistake other failures for one', () => {
    const others = [
      Object.assign(new Error('Rate limit reached'), { statusCode: 429 }),
      Object.assign(new Error('Incorrect API key provided'), { statusCode: 401 }),
      Object.assign(new Error('The server had an error'), { statusCode: 500 }),
      new Error('fetch failed'),
      'not an error',
    ]
    for (const e of others) expect(isModelRefusal(e), String(e)).toBe(false)
  })
})

import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { generateText, Output, tool, type LanguageModel } from 'ai'
import { z } from 'zod'

export type ProviderKind = 'openai' | 'anthropic' | 'google' | 'openai_compatible'
export const PROVIDER_KINDS: readonly ProviderKind[] = ['openai', 'anthropic', 'google', 'openai_compatible']
export interface ProviderConfig { id: string; kind: ProviderKind; name: string; baseUrl?: string; apiKey?: string }
export interface ProviderCapabilities { reachable: boolean; models: string[]; toolCalling: boolean; structuredOutput: boolean; error?: string }
/** A model object as the AI SDK builds it (never a gateway model name). */
export type Model = Exclude<LanguageModel, string>

export class ProviderConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderConfigError'
  }
}

const DEFAULT_BASE: Record<Exclude<ProviderKind, 'openai_compatible'>, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
}

/** The base URL with no trailing slash, checked. Hosted providers fall back to their public address. */
function baseOf(config: ProviderConfig): string {
  const raw = config.baseUrl?.trim() || (config.kind === 'openai_compatible' ? '' : DEFAULT_BASE[config.kind])
  if (!raw) throw new ProviderConfigError('An OpenAI-compatible provider needs a base URL, for example http://localhost:11434/v1.')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ProviderConfigError(`The base URL "${raw}" is not a URL.`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ProviderConfigError('The base URL must start with http:// or https://.')
  return raw.replace(/\/+$/, '')
}

function keyOf(config: ProviderConfig): string | undefined {
  const key = config.apiKey?.trim()
  if (!key && config.kind !== 'openai_compatible') throw new ProviderConfigError(`${config.name} needs an API key.`)
  return key || undefined
}

export function createModel(config: ProviderConfig, modelId: string): Model {
  const baseURL = baseOf(config)
  const apiKey = keyOf(config)
  switch (config.kind) {
    case 'openai': return createOpenAI({ apiKey, baseURL })(modelId)
    case 'anthropic': return createAnthropic({ apiKey, baseURL })(modelId)
    case 'google': return createGoogleGenerativeAI({ apiKey, baseURL })(modelId)
    case 'openai_compatible': return createOpenAICompatible({ name: 'openai-compatible', baseURL, apiKey })(modelId)
  }
}

/** Removes the key from any text that will be shown or logged. */
function scrub(text: string, config: ProviderConfig): string {
  const key = config.apiKey?.trim()
  const out = key ? text.split(key).join('[key]') : text
  return out.replace(/\s+/g, ' ').slice(0, 300)
}
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function getJson(url: string, headers: Record<string, string>, config: ProviderConfig, fetchImpl: typeof fetch): Promise<unknown> {
  let response: Response
  try {
    response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15_000) })
  } catch (e) {
    throw new Error(scrub(`Could not reach ${config.name}: ${messageOf(e)}`, config))
  }
  const text = await response.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }
  if (!response.ok) {
    const detail = z.object({ error: z.object({ message: z.string() }) }).safeParse(body)
    throw new Error(scrub(`${config.name} answered ${response.status}${detail.success ? `: ${detail.data.error.message}` : ''}`, config))
  }
  return body
}

const notAList = (config: ProviderConfig) => new Error(`${config.name} did not answer with a model list.`)

/** The models this key can really use, straight from the provider. Nothing is added from a built-in list. */
export async function listModels(config: ProviderConfig, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  const base = baseOf(config)
  const key = keyOf(config)
  if (config.kind === 'google') {
    const names: string[] = []
    let pageToken = ''
    for (let page = 0; page < 20; page++) {
      const body = await getJson(`${base}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { 'x-goog-api-key': key! }, config, fetchImpl)
      const parsed = z.object({ models: z.array(z.object({ name: z.string(), supportedGenerationMethods: z.array(z.string()).optional() })), nextPageToken: z.string().optional() }).safeParse(body)
      if (!parsed.success) throw notAList(config)
      for (const m of parsed.data.models) {
        if (!m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent')) names.push(m.name.replace(/^models\//, ''))
      }
      if (!parsed.data.nextPageToken) break
      pageToken = parsed.data.nextPageToken
    }
    return names
  }
  const list = z.object({ data: z.array(z.object({ id: z.string() })), has_more: z.boolean().optional(), last_id: z.string().nullish() })
  if (config.kind === 'anthropic') {
    const ids: string[] = []
    let after = ''
    for (let page = 0; page < 20; page++) {
      const body = await getJson(`${base}/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, { 'x-api-key': key!, 'anthropic-version': '2023-06-01' }, config, fetchImpl)
      const parsed = list.safeParse(body)
      if (!parsed.success) throw notAList(config)
      ids.push(...parsed.data.data.map((m) => m.id))
      if (!parsed.data.has_more || !parsed.data.last_id) break
      after = parsed.data.last_id
    }
    return ids
  }
  const body = await getJson(`${base}/models`, key ? { authorization: `Bearer ${key}` } : {}, config, fetchImpl)
  const parsed = list.safeParse(body)
  if (!parsed.success) throw notAList(config)
  return parsed.data.data.map((m) => m.id)
}

// Models a provider lists that cannot review code: embeddings, speech, images, video, moderation and the old completion-only models.
const NOT_TEXT = /embed|rerank|whisper|transcri|tts|audio|realtime|speech|dall-e|image|imagen|sora|veo|video|moderation|^(babbage|davinci|ada|curie)\b/i
export function isTextModel(modelId: string): boolean {
  return !NOT_TEXT.test(modelId)
}

/**
 * The models to offer for this key: the provider's own list, minus models that are not text models.
 *
 * OpenAI's reference says only that GET /models "lists the currently available models"; it does not
 * promise that a project key restricted to some models gets a list restricted the same way. So the
 * list is treated as an upper bound: a model that the provider later refuses for this key is recorded
 * as refused by the caller (see `isModelRefusal`) and is not offered again.
 */
export async function usableModels(config: ProviderConfig, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  return [...new Set(await listModels(config, fetchImpl))].filter(isTextModel)
}

/** True when a failed call means "this key may not use this model", as opposed to a rate limit, a bad key or an outage. */
export function isModelRefusal(e: unknown): boolean {
  if (!(e instanceof Error)) return false
  const x = e as Error & { statusCode?: number; data?: unknown }
  const data = JSON.stringify(x.data ?? '')
  if (/model_not_found|not_found_error/.test(data) && (x.statusCode === 404 || x.statusCode === undefined)) return true
  const text = x.message
  const aboutModel = /model/i.test(text)
  if (/not permitted for this project|does not have access to model|do not have access to (it|the model)/i.test(text)) return true
  return aboutModel && (x.statusCode === 404 || x.statusCode === 403) && /does not exist|not found|access/i.test(text)
}

/**
 * Checks that the provider answers, which models the key has, and whether the chosen model
 * can call tools and return structured output. Two very small model calls; a model the key
 * does not list is never called.
 */
export async function probeProvider(config: ProviderConfig, modelId: string, deps: { fetchImpl?: typeof fetch; model?: Model } = {}): Promise<ProviderCapabilities> {
  let models: string[]
  try {
    models = await usableModels(config, deps.fetchImpl)
  } catch (e) {
    return { reachable: false, models: [], toolCalling: false, structuredOutput: false, error: scrub(messageOf(e), config) }
  }
  if (!models.includes(modelId)) {
    return { reachable: true, models, toolCalling: false, structuredOutput: false, error: `This key cannot use ${modelId}. It can use: ${models.slice(0, 20).join(', ') || 'no models'}.` }
  }
  const model = deps.model ?? createModel(config, modelId)
  const limits = { maxOutputTokens: 200, maxRetries: 0, abortSignal: AbortSignal.timeout(30_000) }
  let error: string | undefined
  const toolCalling = await generateText({
    model,
    prompt: 'Call the ping tool with the word "ok".',
    tools: { ping: tool({ description: 'Answers a ping.', inputSchema: z.object({ word: z.string() }) }) },
    toolChoice: 'required',
    ...limits,
  }).then((r) => r.toolCalls.some((c) => c.toolName === 'ping'), (e: unknown) => { error = scrub(messageOf(e), config); return false })
  const structuredOutput = await generateText({
    model,
    prompt: 'Answer with the JSON object {"ok": true}.',
    output: Output.object({ schema: z.object({ ok: z.boolean() }) }),
    ...limits,
  }).then((r) => typeof r.output.ok === 'boolean', (e: unknown) => { error ??= scrub(messageOf(e), config); return false })
  return { reachable: true, models, toolCalling, structuredOutput, ...(error ? { error } : {}) }
}

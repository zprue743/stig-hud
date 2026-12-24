import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock'
import { BedrockClient, ListFoundationModelsCommand, ListInferenceProfilesCommand } from '@aws-sdk/client-bedrock'
import { fromNodeProviderChain } from '@aws-sdk/credential-providers'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { generateText, Output, tool, ToolChoiceViolationError, type LanguageModel } from 'ai'
import { z } from 'zod'

export type ProviderKind = 'openai' | 'anthropic' | 'google' | 'openai_compatible' | 'bedrock'
export const PROVIDER_KINDS: readonly ProviderKind[] = ['openai', 'anthropic', 'google', 'openai_compatible', 'bedrock']
/**
 * How to reach Amazon Bedrock. `default_chain` uses whatever AWS identity the process already has (a role
 * for the pod or instance, or the standard AWS environment) and stores nothing. `access_key` uses a stored
 * key pair. `api_key` uses a Bedrock API key, kept in `ProviderConfig.apiKey`.
 */
export interface AwsConfig { region: string; auth: 'default_chain' | 'access_key' | 'api_key'; accessKeyId?: string; secretAccessKey?: string; endpoint?: string; fips?: boolean }
export const AWS_AUTH_KINDS: readonly AwsConfig['auth'][] = ['default_chain', 'access_key', 'api_key']
export interface ProviderConfig { id: string; kind: ProviderKind; name: string; baseUrl?: string; apiKey?: string; aws?: AwsConfig }

export interface AwsCredentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string }
/** The two Bedrock listings the model list is built from. Injected in tests. */
export interface BedrockCatalog {
  foundationModels(): Promise<{ modelId: string; outputModalities?: string[]; inferenceTypesSupported?: string[]; lifecycle?: string }[]>
  inferenceProfiles(): Promise<{ inferenceProfileId: string; status?: string }[]>
}
/** What the Bedrock paths take from outside, so tests never touch AWS or the process environment. */
export interface ProviderDeps { credentialProvider?: () => Promise<AwsCredentials>; fetchImpl?: typeof fetch; catalog?: BedrockCatalog }
export interface ProviderCapabilities { reachable: boolean; models: string[]; toolCalling: boolean; structuredOutput: boolean; /** Why the tool test failed, when it did. */ toolProblem?: string; error?: string }
/** A model object as the AI SDK builds it (never a gateway model name). */
export type Model = Exclude<LanguageModel, string>

export class ProviderConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderConfigError'
  }
}

const DEFAULT_BASE: Record<Exclude<ProviderKind, 'openai_compatible' | 'bedrock'>, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
}

/** The base URL with no trailing slash, checked. Hosted providers fall back to their public address. */
function baseOf(config: ProviderConfig): string {
  const raw = config.baseUrl?.trim() || (config.kind === 'openai_compatible' || config.kind === 'bedrock' ? '' : DEFAULT_BASE[config.kind])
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

const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d+$/

/** The checked AWS settings of a Bedrock provider. */
function awsOf(config: ProviderConfig): AwsConfig {
  const aws = config.aws
  const region = aws?.region?.trim() ?? ''
  if (!aws || !region) throw new ProviderConfigError(`${config.name} needs an AWS region, for example us-east-1.`)
  if (!AWS_REGION.test(region)) throw new ProviderConfigError(`"${region}" is not an AWS region name. A region looks like us-east-1 or us-gov-west-1.`)
  if (aws.auth === 'access_key' && !(aws.accessKeyId?.trim() && aws.secretAccessKey?.trim())) throw new ProviderConfigError(`${config.name} is set to sign in with an access key, which needs both the access key ID and the secret access key.`)
  if (aws.auth === 'api_key' && !config.apiKey?.trim()) throw new ProviderConfigError(`${config.name} is set to sign in with a Bedrock API key, which is missing.`)
  if (aws.endpoint?.trim()) hostOf(aws.endpoint)
  return { ...aws, region }
}

function hostOf(endpoint: string): string {
  const raw = endpoint.trim()
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (url.host && url.pathname.replace(/\/+$/, '') === '' && !url.username && !url.search) return url.host
  } catch { /* falls through */ }
  throw new ProviderConfigError(`The endpoint "${raw}" is not a host name. Give the host of a VPC interface endpoint, for example vpce-0abc.bedrock-runtime.us-east-1.vpce.amazonaws.com.`)
}

/**
 * The hosts a Bedrock provider calls: the runtime (model calls) and the control plane (listing models).
 * A private endpoint, when given, is used for both.
 */
export function bedrockHosts(aws: Pick<AwsConfig, 'region' | 'endpoint' | 'fips'>): { runtime: string; control: string } {
  if (aws.endpoint?.trim()) {
    const host = hostOf(aws.endpoint)
    return { runtime: host, control: host }
  }
  const fips = aws.fips ? '-fips' : ''
  return { runtime: `bedrock-runtime${fips}.${aws.region}.amazonaws.com`, control: `bedrock${fips}.${aws.region}.amazonaws.com` }
}

/** The AWS identity for a Bedrock provider that signs requests: the stored key pair, or the server's own identity. */
function awsCredentials(aws: AwsConfig, deps: ProviderDeps): () => Promise<AwsCredentials> {
  if (aws.auth === 'access_key') return async () => ({ accessKeyId: aws.accessKeyId!.trim(), secretAccessKey: aws.secretAccessKey!.trim() })
  return deps.credentialProvider ?? fromNodeProviderChain()
}

function bedrockModel(config: ProviderConfig, modelId: string, deps: ProviderDeps): Model {
  const aws = awsOf(config)
  const common = { region: aws.region, baseURL: `https://${bedrockHosts(aws).runtime}`, fetch: deps.fetchImpl }
  if (aws.auth === 'api_key') return createAmazonBedrock({ ...common, apiKey: config.apiKey!.trim() })(modelId)
  return createAmazonBedrock({ ...common, credentialProvider: awsCredentials(aws, deps) })(modelId)
}

export function createModel(config: ProviderConfig, modelId: string, deps: ProviderDeps = {}): Model {
  if (config.kind === 'bedrock') return bedrockModel(config, modelId, deps)
  const baseURL = baseOf(config)
  const apiKey = keyOf(config)
  switch (config.kind) {
    case 'openai': return createOpenAI({ apiKey, baseURL })(modelId)
    case 'anthropic': return createAnthropic({ apiKey, baseURL })(modelId)
    case 'google': return createGoogleGenerativeAI({ apiKey, baseURL })(modelId)
    case 'openai_compatible': return createOpenAICompatible({ name: 'openai-compatible', baseURL, apiKey })(modelId)
  }
}

const isAccessDenied = (e: unknown) => e instanceof Error && /AccessDenied|UnauthorizedOperation|not authorized/i.test(`${e.name} ${e.message}`)

/** The real Bedrock listings, through the AWS SDK. */
function awsCatalog(config: ProviderConfig, aws: AwsConfig, deps: ProviderDeps): BedrockCatalog {
  const client = new BedrockClient({
    region: aws.region,
    endpoint: `https://${bedrockHosts(aws).control}`,
    ...(aws.auth === 'api_key' ? { token: { token: config.apiKey!.trim() }, authSchemePreference: ['httpBearerAuth'] } : { credentials: awsCredentials(aws, deps) }),
  })
  return {
    async foundationModels() {
      const out = await client.send(new ListFoundationModelsCommand({}))
      return (out.modelSummaries ?? []).filter((m) => m.modelId).map((m) => ({ modelId: m.modelId!, outputModalities: m.outputModalities, inferenceTypesSupported: m.inferenceTypesSupported, lifecycle: m.modelLifecycle?.status }))
    },
    async inferenceProfiles() {
      const all: { inferenceProfileId: string; status?: string }[] = []
      let nextToken: string | undefined
      for (let page = 0; page < 20; page++) {
        const out = await client.send(new ListInferenceProfilesCommand({ maxResults: 1000, nextToken }))
        for (const p of out.inferenceProfileSummaries ?? []) if (p.inferenceProfileId) all.push({ inferenceProfileId: p.inferenceProfileId, status: p.status })
        nextToken = out.nextToken
        if (!nextToken) break
      }
      return all
    },
  }
}

/**
 * What this AWS identity can call in this region: text models that take direct calls, and inference
 * profiles. Bedrock lists every model in the region whether or not access to it has been granted, so
 * the list is an upper bound, like the others; a refused model is recorded by the caller.
 */
async function listBedrockModels(config: ProviderConfig, deps: ProviderDeps): Promise<string[]> {
  const aws = awsOf(config)
  const catalog = deps.catalog ?? awsCatalog(config, aws, deps)
  let models: Awaited<ReturnType<BedrockCatalog['foundationModels']>>
  try {
    models = await catalog.foundationModels()
  } catch (e) {
    if (isAccessDenied(e)) throw new Error(`${config.name} may not list models. Allow bedrock:ListFoundationModels and bedrock:ListInferenceProfiles for the AWS identity ASTRA uses, so it can offer only models that exist in ${aws.region}.`)
    throw new Error(scrub(`Could not list models from ${config.name}: ${messageOf(e)}`, config))
  }
  const ids = models.filter((m) => (!m.outputModalities || m.outputModalities.includes('TEXT')) && (!m.inferenceTypesSupported || m.inferenceTypesSupported.includes('ON_DEMAND'))).map((m) => m.modelId)
  try {
    for (const p of await catalog.inferenceProfiles()) if (!p.status || p.status === 'ACTIVE') ids.push(p.inferenceProfileId)
  } catch (e) {
    // Direct models are still useful when only this listing is refused.
    if (!isAccessDenied(e)) throw new Error(scrub(`Could not list inference profiles from ${config.name}: ${messageOf(e)}`, config))
  }
  return [...new Set(ids)].sort()
}

/** Removes the key from any text that will be shown or logged. */
function scrub(text: string, config: ProviderConfig): string {
  let out = text
  for (const secret of [config.apiKey?.trim(), config.aws?.secretAccessKey?.trim()]) if (secret) out = out.split(secret).join('[key]')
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
export async function listModels(config: ProviderConfig, fetchImpl: typeof fetch = fetch, deps: ProviderDeps = {}): Promise<string[]> {
  if (config.kind === 'bedrock') return listBedrockModels(config, deps)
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

// Models a provider lists that cannot review code: embeddings, speech, images, music, video, moderation, robots, live
// voice, agents with a fixed job (driving a browser, writing research reports) and the old completion-only models.
const NOT_TEXT = /nano-banana|lyria|gemini-omni|robotics|computer-use|deep-research|antigravity|-live\b|embed|rerank|whisper|transcri|tts|audio|realtime|speech|dall-e|image|imagen|sora|veo|video|moderation|^(babbage|davinci|ada|curie)\b/i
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
export async function usableModels(config: ProviderConfig, fetchImpl: typeof fetch = fetch, deps: ProviderDeps = {}): Promise<string[]> {
  return [...new Set(await listModels(config, fetchImpl, deps))].filter(isTextModel)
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
  // Amazon Bedrock: access to the model was never granted, it only answers through an inference profile, or the ID is not one it knows.
  if (/don't have access to the model|on-demand throughput isn.t supported|model identifier is invalid/i.test(text)) return true
  return aboutModel && (x.statusCode === 404 || x.statusCode === 403) && /does not exist|not found|access/i.test(text)
}

/**
 * Output tokens one test call may use. Models that think before answering count the thinking toward this
 * limit (Gemini does, and thinks by default), so a tight one ends the reply before the tool call. The
 * model stops when it is done, so a small answer still costs little.
 */
const PROBE_OUTPUT_TOKENS = 4096
const PROBE_TIMEOUT_MS = 60_000

/**
 * Checks that the provider answers, which models the key has, and whether the chosen model
 * can call tools and return structured output. Two very small model calls; a model the key
 * does not list is never called.
 */
export async function probeProvider(config: ProviderConfig, modelId: string, deps: { fetchImpl?: typeof fetch; model?: Model; catalog?: BedrockCatalog } = {}): Promise<ProviderCapabilities> {
  let models: string[]
  try {
    models = await usableModels(config, deps.fetchImpl, { catalog: deps.catalog })
  } catch (e) {
    return { reachable: false, models: [], toolCalling: false, structuredOutput: false, error: scrub(messageOf(e), config) }
  }
  if (!models.includes(modelId)) {
    return { reachable: true, models, toolCalling: false, structuredOutput: false, error: `This key cannot use ${modelId}. It can use: ${models.slice(0, 20).join(', ') || 'no models'}.` }
  }
  const model = deps.model ?? createModel(config, modelId)
  const limits = () => ({ maxOutputTokens: PROBE_OUTPUT_TOKENS, maxRetries: 0, abortSignal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
  let error: string | undefined
  const toolProblem = await generateText({
    model,
    prompt: 'Call the ping tool with the word "ok".',
    tools: { ping: tool({ description: 'Answers a ping.', inputSchema: z.object({ word: z.string() }) }) },
    toolChoice: 'required',
    ...limits(),
  }).then((r) => (r.toolCalls.some((c) => c.toolName === 'ping') ? undefined : 'the model called a tool it was not given'), (e: unknown) => {
    // The AI SDK throws this when a reply holds no tool call though one was required; anything else is the provider's own error.
    if (!ToolChoiceViolationError.isInstance(e)) return (error = scrub(messageOf(e), config) || 'the call failed without a reason')
    if (e.finishReason === 'length') return `the reply was cut off at ${PROBE_OUTPUT_TOKENS} output tokens, thinking included, before any tool call`
    if (e.finishReason === 'stop') return 'the model answered in text instead of calling the tool'
    return `the model stopped without calling the tool (${e.finishReason})`
  })
  const structuredOutput = await generateText({
    model,
    prompt: 'Answer with the JSON object {"ok": true}.',
    output: Output.object({ schema: z.object({ ok: z.boolean() }) }),
    ...limits(),
  }).then((r) => typeof r.output.ok === 'boolean') // reading `output` throws when the reply held none
    .catch((e: unknown) => { error ??= scrub(messageOf(e), config); return false })
  return { reachable: true, models, toolCalling: !toolProblem, structuredOutput, ...(toolProblem ? { toolProblem } : {}), ...(error ? { error } : {}) }
}

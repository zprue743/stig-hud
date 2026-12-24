import { createModel, isModelRefusal, isTextModel, open, probeProvider, usableModels, ProviderConfigError, seal, type AwsConfig, type BedrockCatalog, type Model, type ProviderConfig, type ProviderKind } from '@astra/ai'
import { asc, eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { modelRoles, providerConfigs } from '../db/schema'
import { appSecret } from '../utils/config'
import { ConflictError, ModelUnavailableError, NotFoundError, ProviderRuleError, RoleNotConfiguredError } from '../utils/errors'

export const ROLES = ['profile', 'assess', 'verify', 'fix'] as const
export type ModelRole = (typeof ROLES)[number]
export const KIND_NAME: Record<ProviderKind, string> = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', openai_compatible: 'OpenAI-compatible', bedrock: 'Amazon Bedrock' }

/** Seams for tests: a fetch for the model list and a factory for the model that is probed or used. */
export interface ProviderDeps { fetchImpl?: typeof fetch; model?: (config: ProviderConfig, modelId: string) => Model; catalog?: BedrockCatalog }
let deps: ProviderDeps = {}
export function setProviderDeps(next: ProviderDeps): void { deps = next }

/** `problem` says why the tool test failed. */
interface Tested { toolCalling: boolean; structuredOutput: boolean; problem?: string }
/** What the last tests learned. `models` is the provider's own list for the saved key. */
/** `refused` holds models the provider turned down for this key, with its reason; they are not offered. */
interface Stored { reachable?: boolean; models?: string[]; tested?: Record<string, Tested>; refused?: Record<string, string>; error?: string }
type Row = typeof providerConfigs.$inferSelect

export interface ProviderView {
  id: string; kind: ProviderKind; name: string; baseUrl: string | null; hasKey: boolean; keyLast4: string | null
  /** Amazon Bedrock only. The access key ID is not a secret; the secret half is never here. */
  aws: AwsView | null
  reachable: boolean | null; models: string[]; tested: Record<string, Tested>; refused: Record<string, string>; error: string | null; lastTestedAt: Date | null
}
/** What is stored for Amazon Bedrock beside the sealed secret (a secret access key or an API key, by `auth`). */
interface StoredAws { region: string; auth: AwsConfig['auth']; accessKeyId?: string; endpoint?: string; fips?: boolean }
export interface AwsView { region: string; auth: AwsConfig['auth']; accessKeyId: string | null; endpoint: string | null; fips: boolean }
const awsView = (a: StoredAws | null): AwsView | null => a ? { region: a.region, auth: a.auth, accessKeyId: a.accessKeyId ?? null, endpoint: a.endpoint ?? null, fips: !!a.fips } : null

/** The only shape of a provider that leaves the server: no key and no ciphertext. A list saved by an older version may still hold models that cannot review code. */
export function view(row: Row): ProviderView {
  const c = row.capabilities as Stored
  return {
    id: row.id, kind: row.kind as ProviderKind, name: row.name, baseUrl: row.baseUrl, hasKey: !!row.keyCiphertext, keyLast4: row.keyLast4, aws: awsView(row.aws as StoredAws | null),
    reachable: c.reachable ?? null, models: offered(c).filter(isTextModel), tested: c.tested ?? {}, refused: c.refused ?? {}, error: c.error ?? null, lastTestedAt: row.lastTestedAt,
  }
}

const offered = (c: Stored): string[] => (c.models ?? []).filter((m) => !c.refused?.[m])

function configOf(row: Row): ProviderConfig {
  const secret = row.keyCiphertext ? open(row.keyCiphertext, appSecret()) : undefined
  if (row.kind === 'bedrock') {
    const a = (row.aws ?? { region: '', auth: 'default_chain' }) as StoredAws
    return {
      id: row.id, kind: 'bedrock', name: row.name,
      aws: { region: a.region, auth: a.auth, accessKeyId: a.accessKeyId, endpoint: a.endpoint, fips: a.fips, ...(a.auth === 'access_key' ? { secretAccessKey: secret } : {}) },
      ...(a.auth === 'api_key' && secret ? { apiKey: secret } : {}),
    }
  }
  return {
    id: row.id, kind: row.kind as ProviderKind, name: row.name,
    ...(row.baseUrl ? { baseUrl: row.baseUrl } : {}),
    ...(row.keyCiphertext ? { apiKey: open(row.keyCiphertext, appSecret()) } : {}),
  }
}
const modelFor = (config: ProviderConfig, modelId: string): Model => (deps.model ?? createModel)(config, modelId)
const last4 = (key: string) => key.slice(-4)

async function rowOf(db: Db, id: string): Promise<Row> {
  const [row] = await db.select().from(providerConfigs).where(eq(providerConfigs.id, id))
  if (!row) throw new NotFoundError()
  return row
}

export async function listProviders(db: Db): Promise<ProviderView[]> {
  return (await db.select().from(providerConfigs).orderBy(asc(providerConfigs.createdAt))).map(view)
}

export interface AwsInput { region: string; auth: AwsConfig['auth']; accessKeyId?: string; secretAccessKey?: string; endpoint?: string; fips?: boolean }
export interface ProviderInput { kind: ProviderKind; name?: string; baseUrl?: string; apiKey?: string; aws?: AwsInput }

/** Splits Bedrock settings into what is stored in the clear and the one secret that is sealed. */
function bedrockParts(name: string, aws: AwsInput | undefined, apiKey: string | undefined, id: string): { stored: StoredAws; secret: string | undefined } {
  const a = aws ?? { region: '', auth: 'default_chain' as const }
  const stored: StoredAws = {
    region: a.region.trim(), auth: a.auth,
    ...(a.auth === 'access_key' && a.accessKeyId?.trim() ? { accessKeyId: a.accessKeyId.trim() } : {}),
    ...(a.endpoint?.trim() ? { endpoint: a.endpoint.trim() } : {}),
    ...(a.fips ? { fips: true } : {}),
  }
  const secret = a.auth === 'access_key' ? a.secretAccessKey?.trim() || undefined : a.auth === 'api_key' ? apiKey : undefined
  check({ id, kind: 'bedrock', name, aws: { ...stored, ...(a.auth === 'access_key' ? { secretAccessKey: secret } : {}) }, ...(a.auth === 'api_key' ? { apiKey: secret } : {}) })
  return { stored, secret }
}
/** Checks the settings the way the model factory will, so a bad one is refused when saved. */
function check(config: ProviderConfig): void {
  createModel(config, 'check')
}

export async function addProvider(db: Db, input: ProviderInput): Promise<ProviderView> {
  const name = input.name?.trim() || KIND_NAME[input.kind]
  const apiKey = input.apiKey?.trim() || undefined
  const baseUrl = input.baseUrl?.trim().replace(/\/+$/, '') || undefined
  const bedrock = input.kind === 'bedrock' ? bedrockParts(name, input.aws, apiKey, 'new') : null
  if (!bedrock) check({ id: 'new', kind: input.kind, name, baseUrl, apiKey })
  if (input.kind !== 'openai_compatible') {
    const [existing] = await db.select({ id: providerConfigs.id }).from(providerConfigs).where(eq(providerConfigs.kind, input.kind))
    if (existing) throw new ConflictError(`${KIND_NAME[input.kind]} is already set up. Replace its key instead.`, { id: existing.id })
  }
  const [row] = await db.insert(providerConfigs).values({
    kind: input.kind, name, baseUrl: bedrock ? null : baseUrl ?? null,
    ...(bedrock
      ? { aws: bedrock.stored, keyCiphertext: bedrock.secret ? seal(bedrock.secret, appSecret()) : null, keyLast4: bedrock.secret ? last4(bedrock.secret) : null }
      : { keyCiphertext: apiKey ? seal(apiKey, appSecret()) : null, keyLast4: apiKey ? last4(apiKey) : null }),
  }).returning()
  return view(row!)
}

/** Changes a provider. A new key or address drops what was learned, because the models may differ. */
export async function updateProvider(db: Db, id: string, patch: { name?: string; baseUrl?: string; apiKey?: string | null; aws?: AwsInput }): Promise<{ provider: ProviderView; keyChanged: boolean }> {
  const row = await rowOf(db, id)
  const current = configOf(row)
  const name = patch.name?.trim() || row.name
  if (row.kind === 'bedrock') {
    if (!patch.aws) {
      const [renamed] = await db.update(providerConfigs).set({ name }).where(eq(providerConfigs.id, id)).returning()
      return { provider: view(renamed!), keyChanged: false }
    }
    // A secret left blank keeps the stored one, as long as the sign-in method has not changed.
    const before = row.aws as StoredAws
    const kept = patch.aws.auth === before.auth ? (before.auth === 'access_key' ? current.aws?.secretAccessKey : current.apiKey) : undefined
    const aws = { ...patch.aws, secretAccessKey: patch.aws.secretAccessKey?.trim() || (patch.aws.auth === 'access_key' ? kept : undefined) }
    const { stored, secret } = bedrockParts(name, aws, patch.apiKey?.trim() || (patch.aws.auth === 'api_key' ? kept : undefined), id)
    const keyChanged = secret !== kept || patch.aws.auth !== before.auth
    const [next] = await db.update(providerConfigs).set({
      name, aws: stored, keyCiphertext: secret ? seal(secret, appSecret()) : null, keyLast4: secret ? last4(secret) : null, capabilities: {}, lastTestedAt: null,
    }).where(eq(providerConfigs.id, id)).returning()
    return { provider: view(next!), keyChanged }
  }
  const baseUrl = patch.baseUrl === undefined ? row.baseUrl : patch.baseUrl.trim().replace(/\/+$/, '') || null
  const apiKey = patch.apiKey === undefined ? current.apiKey : patch.apiKey?.trim() || undefined
  check({ id, kind: current.kind, name, baseUrl: baseUrl ?? undefined, apiKey })
  const keyChanged = patch.apiKey !== undefined && apiKey !== current.apiKey
  const reset = keyChanged || baseUrl !== row.baseUrl
  const [next] = await db.update(providerConfigs).set({
    name, baseUrl,
    ...(keyChanged ? { keyCiphertext: apiKey ? seal(apiKey, appSecret()) : null, keyLast4: apiKey ? last4(apiKey) : null } : {}),
    ...(reset ? { capabilities: {}, lastTestedAt: null } : {}),
  }).where(eq(providerConfigs.id, id)).returning()
  return { provider: view(next!), keyChanged }
}

export async function removeProvider(db: Db, id: string): Promise<ProviderView> {
  const row = await rowOf(db, id)
  await db.delete(providerConfigs).where(eq(providerConfigs.id, id))
  return view(row)
}

async function remember(db: Db, row: Row, patch: Stored): Promise<void> {
  const before = row.capabilities as Stored
  await db.update(providerConfigs).set({ capabilities: { ...before, ...patch, tested: { ...before.tested, ...patch.tested }, refused: patch.refused ?? before.refused ?? {} }, lastTestedAt: new Date() }).where(eq(providerConfigs.id, row.id))
}

/** Asks the provider which models the saved key can use, and stores the answer. */
export async function refreshModels(db: Db, id: string): Promise<string[]> {
  const row = await rowOf(db, id)
  const models = await usableModels(configOf(row), deps.fetchImpl, { catalog: deps.catalog })
  await remember(db, row, { reachable: true, models, error: undefined })
  return offered({ ...(row.capabilities as Stored), models })
}

/** The daily refresh of every provider's model list. A provider that does not answer is marked unreachable. */
export async function refreshAllProviders(db: Db): Promise<{ refreshed: number; failed: number }> {
  let refreshed = 0
  let failed = 0
  for (const row of await db.select().from(providerConfigs)) {
    const r = await testProvider(db, row.id)
    if (r.reachable) refreshed++
    else failed++
  }
  return { refreshed, failed }
}

/**
 * Called when a model call fails. If the provider said the key may not use the model, the model is
 * recorded as refused so it is no longer offered or used, and true is returned.
 */
export async function reportModelFailure(db: Db, providerConfigId: string, modelId: string, error: unknown): Promise<boolean> {
  if (!isModelRefusal(error)) return false
  const row = await rowOf(db, providerConfigId)
  const before = row.capabilities as Stored
  const reason = (error as Error).message.replace(/\s+/g, ' ').slice(0, 200)
  await db.update(providerConfigs).set({ capabilities: { ...before, refused: { ...before.refused, [modelId]: reason } } }).where(eq(providerConfigs.id, row.id))
  return true
}

export interface TestResult { reachable: boolean; models: string[]; toolCalling?: boolean; structuredOutput?: boolean; error?: string }
/**
 * Tests a provider. With no model it only reads the model list, which costs nothing.
 * With a model it also makes two very small calls to learn whether tools and structured output work.
 */
export async function testProvider(db: Db, id: string, modelId?: string): Promise<TestResult> {
  const row = await rowOf(db, id)
  const config = configOf(row)
  if (!modelId) {
    try {
      const models = await usableModels(config, deps.fetchImpl, { catalog: deps.catalog })
      await remember(db, row, { reachable: true, models, error: undefined })
      return { reachable: true, models: offered({ ...(row.capabilities as Stored), models }) }
    } catch (e) {
      const error = (e as Error).message
      await remember(db, row, { reachable: false, error })
      return { reachable: false, models: [], error }
    }
  }
  const result = await probeProvider(config, modelId, { fetchImpl: deps.fetchImpl, model: modelFor(config, modelId), catalog: deps.catalog })
  const listed = result.models.includes(modelId)
  const before = row.capabilities as Stored
  const worked = listed && (result.toolCalling || result.structuredOutput)
  await remember(db, row, {
    ...(worked && before.refused?.[modelId] ? { refused: Object.fromEntries(Object.entries(before.refused).filter(([m]) => m !== modelId)) } : {}),
    reachable: result.reachable, error: result.error,
    ...(result.reachable ? { models: result.models } : {}),
    ...(listed ? { tested: { [modelId]: { toolCalling: result.toolCalling, structuredOutput: result.structuredOutput, ...(result.toolProblem ? { problem: result.toolProblem } : {}) } } } : {}),
  })
  return result
}

export interface RoleView { role: ModelRole; providerConfigId: string | null; modelId: string | null; label: string | null; structuredOutput: boolean | null; available: boolean | null }
export async function listRoles(db: Db): Promise<RoleView[]> {
  const rows = await db.select({ role: modelRoles.role, providerConfigId: modelRoles.providerConfigId, modelId: modelRoles.modelId, name: providerConfigs.name, capabilities: providerConfigs.capabilities })
    .from(modelRoles).innerJoin(providerConfigs, eq(providerConfigs.id, modelRoles.providerConfigId))
  return ROLES.map((role) => {
    const r = rows.find((x) => x.role === role)
    if (!r) return { role, providerConfigId: null, modelId: null, label: null, structuredOutput: null, available: null }
    const c = r.capabilities as Stored
    return { role, providerConfigId: r.providerConfigId, modelId: r.modelId, label: `${r.name}, ${r.modelId}`, structuredOutput: c.tested?.[r.modelId]?.structuredOutput ?? null, available: offered(c).includes(r.modelId) }
  })
}

/**
 * Gives a job to a model. The model must be one the saved key can use and must call tools;
 * a model that has not passed the tool test yet is tested first, also when an earlier test failed,
 * because the cause may have been a limit or an outage that has passed.
 */
export async function setRole(db: Db, role: ModelRole, providerConfigId: string | null, modelId?: string): Promise<void> {
  if (!providerConfigId) {
    await db.delete(modelRoles).where(eq(modelRoles.role, role))
    return
  }
  if (!modelId) throw new ProviderRuleError('Choose a model.')
  let row = await rowOf(db, providerConfigId)
  if (!(row.capabilities as Stored).tested?.[modelId]?.toolCalling) {
    const result = await testProvider(db, providerConfigId, modelId)
    if (!result.reachable) throw new ProviderRuleError(`${row.name} could not be reached: ${result.error ?? 'no answer'}`)
    if (!result.models.includes(modelId)) throw new ProviderRuleError(result.error ?? `The saved key cannot use ${modelId}.`)
    row = await rowOf(db, providerConfigId)
  }
  const stored = row.capabilities as Stored
  if (!offered(stored).includes(modelId)) throw new ProviderRuleError(`The saved key cannot use ${modelId}${stored.refused?.[modelId] ? `: ${stored.refused[modelId]}` : '.'}`)
  const tested = stored.tested?.[modelId]
  if (!tested?.toolCalling) throw new ProviderRuleError(`${modelId} did not pass the tool test: ${(tested?.problem ?? 'no tool was called').replace(/\.$/, '')}. Scans need tool calling, so it cannot be given a job yet. Choose it again to repeat the test.`)
  await db.insert(modelRoles).values({ role, providerConfigId, modelId })
    .onConflictDoUpdate({ target: modelRoles.role, set: { providerConfigId, modelId } })
}

/** The model that does a job. Throws RoleNotConfiguredError when no model is chosen. */
export async function resolveRole(db: Db, role: ModelRole): Promise<{ model: Model; label: string; structuredOutput: boolean; providerConfigId: string; modelId: string }> {
  const [r] = await db.select().from(modelRoles).where(eq(modelRoles.role, role))
  if (!r) throw new RoleNotConfiguredError(role)
  const row = await rowOf(db, r.providerConfigId)
  const stored = row.capabilities as Stored
  if (!offered(stored).includes(r.modelId)) throw new ModelUnavailableError(role, r.modelId, stored.refused?.[r.modelId])
  return {
    model: modelFor(configOf(row), r.modelId),
    label: `${row.name}, ${r.modelId}`,
    structuredOutput: (row.capabilities as Stored).tested?.[r.modelId]?.structuredOutput ?? false,
    providerConfigId: row.id, modelId: r.modelId,
  }
}

export { ModelUnavailableError, ProviderConfigError, ProviderRuleError, RoleNotConfiguredError }

/**
 * A deployment that names a Bedrock region in its environment gets the provider without anyone pasting
 * a key: it is added once, signing in with the server's own AWS identity. Later starts leave it alone,
 * so changes made in the admin area stay.
 */
export async function seedBedrock(db: Db, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const region = env.ASTRA_BEDROCK_REGION?.trim()
  if (!region) return false
  const [existing] = await db.select({ id: providerConfigs.id }).from(providerConfigs).where(eq(providerConfigs.kind, 'bedrock'))
  if (existing) return false
  await addProvider(db, { kind: 'bedrock', aws: { region, auth: 'default_chain', endpoint: env.ASTRA_BEDROCK_ENDPOINT?.trim() || undefined, fips: /^(1|true|yes)$/i.test(env.ASTRA_BEDROCK_FIPS?.trim() ?? '') } })
  return true
}

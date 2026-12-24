import { MockLanguageModelV4 } from 'ai/test'
import { eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { auditLog, modelRoles, providerConfigs } from '../server/db/schema'
import { ModelUnavailableError, refreshAllProviders, seedBedrock, reportModelFailure, resolveRole, RoleNotConfiguredError, setProviderDeps } from '../server/repos/providers'
import { signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedTeam } from './helpers/seed'

const db = useTestDb()
const KEY = 'sk-test-PLAINKEY-4f2a'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
const toolCall = { content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'ping', input: '{"word":"ok"}' }], finishReason: { unified: 'tool-calls' as const, raw: undefined }, usage, warnings: [] }
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], finishReason: { unified: 'stop' as const, raw: undefined }, usage, warnings: [] })

/** A provider that lists `models`; `tools` says whether its models call tools. */
function fakeProvider(models: string[], tools = true) {
  const called: string[] = []
  setProviderDeps({
    fetchImpl: (async () => new Response(JSON.stringify({ data: models.map((id) => ({ id })) }), { status: 200 })) as typeof fetch,
    model: (_config, modelId) => new MockLanguageModelV4({
      modelId,
      doGenerate: async (o) => {
        called.push(modelId)
        return o.responseFormat?.type === 'json' ? text('{"ok":true}') : tools ? toolCall : text('pong')
      },
    }),
  })
  return called
}
afterEach(() => setProviderDeps({}))

async function addOpenAi(admin: Awaited<ReturnType<typeof signInAs>>) {
  const r = await admin.send('POST', '/api/providers', { kind: 'openai', apiKey: KEY })
  expect(r.status).toBe(200)
  return r.body.id as string
}

test('a saved key is sealed, and no reply ever contains it', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  const [row] = await db().select().from(providerConfigs).where(eq(providerConfigs.id, id))
  expect(row!.keyCiphertext).toBeTruthy()
  expect(row!.keyCiphertext).not.toContain(KEY)
  expect(row!.keyLast4).toBe('4f2a')

  const list = await admin.get('/api/providers')
  expect(list.status).toBe(200)
  expect(list.body.providers).toHaveLength(1)
  expect(list.body.providers[0]).toMatchObject({ id, kind: 'openai', name: 'OpenAI', keyLast4: '4f2a', hasKey: true })
  expect(list.text).not.toContain(KEY)
  expect(list.text).not.toContain(row!.keyCiphertext!)
  expect(list.text).not.toContain('keyCiphertext')
})

test('only an admin can read or change providers and model roles', async () => {
  const teamId = await seedTeam(db())
  const lead = await signInAs(db(), { teams: { [teamId]: 'lead' } })
  expect((await lead.get('/api/providers')).status).toBe(403)
  expect((await lead.send('POST', '/api/providers', { kind: 'openai', apiKey: KEY })).status).toBe(403)
  expect((await lead.send('PUT', '/api/model-roles', { role: 'assess', providerConfigId: null })).status).toBe(403)
  expect(await db().select().from(providerConfigs)).toHaveLength(0)
})

test('a hosted provider needs a key, a compatible one needs a base URL, and each hosted kind is added once', async () => {
  const admin = await signInAs(db(), { admin: true })
  expect((await admin.send('POST', '/api/providers', { kind: 'anthropic' })).status).toBe(400)
  expect((await admin.send('POST', '/api/providers', { kind: 'openai_compatible', name: 'Lab' })).status).toBe(400)
  expect((await admin.send('POST', '/api/providers', { kind: 'openai_compatible', name: 'Lab', baseUrl: 'ftp://x' })).status).toBe(400)
  expect((await admin.send('POST', '/api/providers', { kind: 'openai_compatible', name: 'Lab', baseUrl: 'http://vllm:8000/v1' })).status).toBe(200)
  await addOpenAi(admin)
  expect((await admin.send('POST', '/api/providers', { kind: 'openai', apiKey: KEY })).status).toBe(409)
})

test('testing a provider lists the models the key can use and stores them', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  const called = fakeProvider(['gpt-6-luna', 'gpt-6.2-sol'])
  const r = await admin.send('POST', `/api/providers/${id}/test`, {})
  expect(r.body).toMatchObject({ reachable: true, models: ['gpt-6-luna', 'gpt-6.2-sol'] })
  expect(called).toEqual([])
  const full = await admin.send('POST', `/api/providers/${id}/test`, { modelId: 'gpt-6-luna' })
  expect(full.body).toMatchObject({ reachable: true, toolCalling: true, structuredOutput: true })
  const list = await admin.get('/api/providers')
  expect(list.body.providers[0].models).toEqual(['gpt-6-luna', 'gpt-6.2-sol'])
  expect(list.body.providers[0].tested['gpt-6-luna']).toEqual({ toolCalling: true, structuredOutput: true })
  expect(list.body.providers[0].lastTestedAt).toBeTruthy()
  expect((await admin.get(`/api/providers/${id}/models`)).body).toEqual({ models: ['gpt-6-luna', 'gpt-6.2-sol'] })
})

test('an unreachable provider reports the failure without the key', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  setProviderDeps({ fetchImpl: (async () => { throw new Error(`refused for ${KEY}`) }) as unknown as typeof fetch })
  const r = await admin.send('POST', `/api/providers/${id}/test`, {})
  expect(r.status).toBe(200)
  expect(r.body.reachable).toBe(false)
  expect(r.text).not.toContain(KEY)
})

test('a role takes a model the key can use that calls tools, and nothing else', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  fakeProvider(['gpt-6-luna'])
  await expect(resolveRole(db(), 'assess')).rejects.toBeInstanceOf(RoleNotConfiguredError)

  const unlisted = await admin.send('PUT', '/api/model-roles', { role: 'assess', providerConfigId: id, modelId: 'gpt-6.3-astra' })
  expect(unlisted.status).toBe(422)

  const ok = await admin.send('PUT', '/api/model-roles', { role: 'assess', providerConfigId: id, modelId: 'gpt-6-luna' })
  expect(ok.status).toBe(200)
  const roles = await admin.get('/api/model-roles')
  expect(roles.body.roles.find((r: { role: string }) => r.role === 'assess')).toMatchObject({ providerConfigId: id, modelId: 'gpt-6-luna', label: 'OpenAI, gpt-6-luna' })
  expect(roles.body.roles.map((r: { role: string }) => r.role)).toEqual(['profile', 'assess', 'verify', 'fix'])

  const resolved = await resolveRole(db(), 'assess')
  expect(resolved).toMatchObject({ label: 'OpenAI, gpt-6-luna', structuredOutput: true })
  expect(resolved.model.modelId).toBe('gpt-6-luna')

  expect((await admin.send('PUT', '/api/model-roles', { role: 'assess', providerConfigId: null })).status).toBe(200)
  await expect(resolveRole(db(), 'assess')).rejects.toBeInstanceOf(RoleNotConfiguredError)
})

test('a model that cannot call tools is refused for a role', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  fakeProvider(['tiny-model'], false)
  const r = await admin.send('PUT', '/api/model-roles', { role: 'verify', providerConfigId: id, modelId: 'tiny-model' })
  expect(r.status).toBe(422)
  expect(r.body.statusMessage ?? r.body.message).toMatch(/tool/i)
  expect(await db().select().from(modelRoles)).toHaveLength(0)
})

test('a model that failed its tool test is tested again when it is chosen, and the message gives the reason', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  let working = false
  setProviderDeps({
    fetchImpl: (async () => new Response(JSON.stringify({ data: [{ id: 'gemini-3.8-flash' }] }), { status: 200 })) as typeof fetch,
    model: (_config, modelId) => new MockLanguageModelV4({
      modelId,
      doGenerate: async (o) => {
        if (!working) throw new Error('Quota exceeded for this project')
        return o.responseFormat?.type === 'json' ? text('{"ok":true}') : toolCall
      },
    }),
  })
  const choose = () => admin.send('PUT', '/api/model-roles', { role: 'assess', providerConfigId: id, modelId: 'gemini-3.8-flash' })
  const failed = await choose()
  expect(failed.status).toBe(422)
  expect(failed.text).toContain('Quota exceeded for this project')
  working = true
  expect((await choose()).status).toBe(200)
})

test('key changes and removals are written to the audit log without the key', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  fakeProvider(['gpt-6-luna'])
  await admin.send('PUT', '/api/model-roles', { role: 'fix', providerConfigId: id, modelId: 'gpt-6-luna' })
  const replaced = await admin.send('PUT', `/api/providers/${id}`, { apiKey: 'sk-test-NEWKEY-9c1d' })
  expect(replaced.body).toMatchObject({ keyLast4: '9c1d' })
  // A new key may have different models: what was learned about the old one is dropped.
  expect(replaced.body.models).toEqual([])
  expect((await admin.send('DELETE', `/api/providers/${id}`)).status).toBe(200)
  expect(await db().select().from(modelRoles)).toHaveLength(0)

  const log = await db().select().from(auditLog)
  expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(['provider.added', 'provider.key_changed', 'provider.removed', 'model_role.set']))
  expect(JSON.stringify(log)).not.toContain('PLAINKEY')
  expect(JSON.stringify(log)).not.toContain('NEWKEY')
})

test('limits are part of the installation settings', async () => {
  const admin = await signInAs(db(), { admin: true })
  const r = await admin.send('PUT', '/api/settings', { defaultTokenBudget: 500_000, workerCount: 2, exclusionGlobs: ['.env*', '**/secrets/**'] })
  expect(r.status).toBe(200)
  expect((await admin.get('/api/settings')).body).toMatchObject({ defaultTokenBudget: 500_000, workerCount: 2, exclusionGlobs: ['.env*', '**/secrets/**'] })
  expect((await admin.send('PUT', '/api/settings', { workerCount: 0 })).status).toBe(400)
  expect((await admin.send('PUT', '/api/settings', { defaultTokenBudget: 10 })).status).toBe(400)
})

test('models that are not text models are left out of the list', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  fakeProvider(['gpt-6-luna', 'text-embedding-3-large', 'whisper-1'])
  expect((await admin.get(`/api/providers/${id}/models`)).body).toEqual({ models: ['gpt-6-luna'] })
  expect((await admin.send('PUT', '/api/model-roles', { role: 'assess', providerConfigId: id, modelId: 'whisper-1' })).status).toBe(422)
})

test('a model the provider refuses is dropped, and a job that used it needs attention', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  fakeProvider(['gpt-6-luna', 'gpt-6.2-sol'])
  await admin.send('PUT', '/api/model-roles', { role: 'assess', providerConfigId: id, modelId: 'gpt-6.2-sol' })

  const refusal = Object.assign(new Error('Project `proj_1` does not have access to model `gpt-6.2-sol`'), { statusCode: 403 })
  expect(await reportModelFailure(db(), id, 'gpt-6.2-sol', refusal)).toBe(true)
  expect(await reportModelFailure(db(), id, 'gpt-6-luna', Object.assign(new Error('Rate limit'), { statusCode: 429 }))).toBe(false)

  const list = await admin.get('/api/providers')
  expect(list.body.providers[0].models).toEqual(['gpt-6-luna'])
  expect(list.body.providers[0].refused['gpt-6.2-sol']).toMatch(/does not have access/)
  // Reading the provider's list again does not bring a refused model back.
  expect((await admin.get(`/api/providers/${id}/models`)).body).toEqual({ models: ['gpt-6-luna'] })

  const roles = await admin.get('/api/model-roles')
  expect(roles.body.roles.find((r: { role: string }) => r.role === 'assess')).toMatchObject({ modelId: 'gpt-6.2-sol', available: false })
  const error = await resolveRole(db(), 'assess').catch((e: Error) => e)
  expect(error).toBeInstanceOf(ModelUnavailableError)
  expect((error as Error).message).toContain('gpt-6.2-sol')

  // A test that succeeds clears the refusal.
  const again = await admin.send('POST', `/api/providers/${id}/test`, { modelId: 'gpt-6.2-sol' })
  expect(again.body).toMatchObject({ toolCalling: true })
  expect((await resolveRole(db(), 'assess')).modelId).toBe('gpt-6.2-sol')
})

test('a job whose model left the provider\'s list needs attention', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  fakeProvider(['gpt-6-luna', 'gpt-6.2-sol'])
  await admin.send('PUT', '/api/model-roles', { role: 'verify', providerConfigId: id, modelId: 'gpt-6.2-sol' })
  fakeProvider(['gpt-6-luna'])
  expect(await refreshAllProviders(db())).toEqual({ refreshed: 1, failed: 0 })
  await expect(resolveRole(db(), 'verify')).rejects.toBeInstanceOf(ModelUnavailableError)
  const roles = await admin.get('/api/model-roles')
  expect(roles.body.roles.find((r: { role: string }) => r.role === 'verify').available).toBe(false)
})

test('Amazon Bedrock with the server identity stores no secret', async () => {
  const admin = await signInAs(db(), { admin: true })
  const r = await admin.send('POST', '/api/providers', { kind: 'bedrock', aws: { region: 'us-gov-west-1', auth: 'default_chain', fips: true } })
  expect(r.status).toBe(200)
  expect(r.body).toMatchObject({ kind: 'bedrock', name: 'Amazon Bedrock', hasKey: false, keyLast4: null, aws: { region: 'us-gov-west-1', auth: 'default_chain', fips: true, endpoint: null, accessKeyId: null } })
  const [row] = await db().select().from(providerConfigs)
  expect(row!.keyCiphertext).toBeNull()
})

test('Amazon Bedrock with an access key seals the secret half and never returns it', async () => {
  const admin = await signInAs(db(), { admin: true })
  const SECRET = 'wJalrXUtnFEMI-TEST-SECRET-9zQ1'
  const r = await admin.send('POST', '/api/providers', { kind: 'bedrock', aws: { region: 'us-east-1', auth: 'access_key', accessKeyId: 'AKIATESTTESTTEST', secretAccessKey: SECRET } })
  expect(r.status).toBe(200)
  expect(r.body).toMatchObject({ hasKey: true, keyLast4: '9zQ1', aws: { auth: 'access_key', accessKeyId: 'AKIATESTTESTTEST' } })
  expect(JSON.stringify(r.body)).not.toContain(SECRET)
  const [row] = await db().select().from(providerConfigs)
  expect(row!.keyCiphertext).toBeTruthy()
  expect(JSON.stringify(row)).not.toContain(SECRET)
  expect(JSON.stringify((await admin.send('GET', '/api/providers')).body)).not.toContain(SECRET)
})

test('Amazon Bedrock refuses settings that cannot work, and is set up only once', async () => {
  const admin = await signInAs(db(), { admin: true })
  expect((await admin.send('POST', '/api/providers', { kind: 'bedrock' })).status).toBe(400)
  expect((await admin.send('POST', '/api/providers', { kind: 'bedrock', aws: { region: 'not a region', auth: 'default_chain' } })).status).toBe(400)
  expect((await admin.send('POST', '/api/providers', { kind: 'bedrock', aws: { region: 'us-east-1', auth: 'access_key', accessKeyId: 'AKIA' } })).status).toBe(400)
  expect((await admin.send('POST', '/api/providers', { kind: 'bedrock', aws: { region: 'us-east-1', auth: 'default_chain' } })).status).toBe(200)
  expect((await admin.send('POST', '/api/providers', { kind: 'bedrock', aws: { region: 'us-west-2', auth: 'default_chain' } })).status).toBe(409)
})

test('changing the Bedrock region or sign-in forgets what was learned about its models', async () => {
  const admin = await signInAs(db(), { admin: true })
  const added = await admin.send('POST', '/api/providers', { kind: 'bedrock', aws: { region: 'us-east-1', auth: 'default_chain' } })
  await db().update(providerConfigs).set({ capabilities: { reachable: true, models: ['anthropic.claude-a'] } }).where(eq(providerConfigs.id, added.body.id))
  const r = await admin.send('PUT', `/api/providers/${added.body.id}`, { aws: { region: 'us-west-2', auth: 'default_chain' } })
  expect(r.status).toBe(200)
  expect(r.body).toMatchObject({ models: [], aws: { region: 'us-west-2' } })
})

test('with a Bedrock region in the environment, the first start adds the provider once', async () => {
  expect(await seedBedrock(db(), {})).toBe(false)
  expect(await db().select().from(providerConfigs)).toEqual([])
  expect(await seedBedrock(db(), { ASTRA_BEDROCK_REGION: 'us-east-1', ASTRA_BEDROCK_FIPS: '1', ASTRA_BEDROCK_ENDPOINT: 'vpce-1.example' })).toBe(true)
  expect(await seedBedrock(db(), { ASTRA_BEDROCK_REGION: 'us-east-1' })).toBe(false)
  const rows = await db().select().from(providerConfigs)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ kind: 'bedrock', name: 'Amazon Bedrock', keyCiphertext: null, aws: { region: 'us-east-1', auth: 'default_chain', fips: true, endpoint: 'vpce-1.example' } })
})

test('a list saved earlier offers only the models that can review code', async () => {
  const admin = await signInAs(db(), { admin: true })
  const id = await addOpenAi(admin)
  await db().update(providerConfigs).set({ capabilities: { reachable: true, models: ['gemini-4-helium', 'lyria-3.5', 'gemini-nano-banana-2.1'] } }).where(eq(providerConfigs.id, id))
  expect((await admin.get('/api/providers')).body.providers[0].models).toEqual(['gemini-4-helium'])
})

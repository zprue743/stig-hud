import { generateText } from 'ai'
import { describe, expect, it } from 'vitest'
import { bedrockHosts, createModel, isModelRefusal, listModels, ProviderConfigError, type BedrockCatalog, type ProviderConfig } from '../src/providers'

const base: ProviderConfig = { id: 'p1', kind: 'bedrock', name: 'Amazon Bedrock' }
const denied = () => Object.assign(new Error('User is not authorized to perform: bedrock:ListFoundationModels'), { name: 'AccessDeniedException' })

describe('bedrockHosts', () => {
  it('names the regional runtime and control hosts', () => {
    expect(bedrockHosts({ region: 'us-gov-west-1' })).toEqual({ runtime: 'bedrock-runtime.us-gov-west-1.amazonaws.com', control: 'bedrock.us-gov-west-1.amazonaws.com' })
  })
  it('names the FIPS hosts when asked', () => {
    expect(bedrockHosts({ region: 'us-east-1', fips: true })).toEqual({ runtime: 'bedrock-runtime-fips.us-east-1.amazonaws.com', control: 'bedrock-fips.us-east-1.amazonaws.com' })
  })
  it('uses a private endpoint for both when one is given', () => {
    expect(bedrockHosts({ region: 'us-east-1', endpoint: 'vpce-1.example' })).toEqual({ runtime: 'vpce-1.example', control: 'vpce-1.example' })
    expect(bedrockHosts({ region: 'us-east-1', endpoint: 'https://vpce-1.example/' }).runtime).toBe('vpce-1.example')
  })
})

describe('createModel for Bedrock', () => {
  it('needs a region', () => {
    expect(() => createModel(base, 'm')).toThrow(ProviderConfigError)
    expect(() => createModel({ ...base, aws: { region: '', auth: 'default_chain' } }, 'm')).toThrow(/region/i)
  })
  it('refuses a region that is not a region name, so it cannot change the host', () => {
    expect(() => createModel({ ...base, aws: { region: 'us-east-1.evil.example/', auth: 'default_chain' } }, 'm')).toThrow(/region/i)
  })
  it('needs both halves of an access key', () => {
    expect(() => createModel({ ...base, aws: { region: 'us-east-1', auth: 'access_key', accessKeyId: 'AKIA' } }, 'm')).toThrow(/access key/i)
  })
  it('needs the key for API key sign-in', () => {
    expect(() => createModel({ ...base, aws: { region: 'us-east-1', auth: 'api_key' } }, 'm')).toThrow(/API key/i)
  })
  it('with the server identity, signs with the injected credentials and calls the regional host', async () => {
    let asked = 0
    const calls: { url: string; auth: string }[] = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') ?? '' })
      return new Response(JSON.stringify({ message: 'stop here' }), { status: 400, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const model = createModel({ ...base, aws: { region: 'us-gov-west-1', auth: 'default_chain', fips: true } }, 'anthropic.claude-x', {
      credentialProvider: async () => { asked++; return { accessKeyId: 'AKIAINJECTED', secretAccessKey: 'secret' } },
      fetchImpl,
    })
    expect(model.provider).toMatch(/^amazon-bedrock/)
    await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => {})
    expect(asked).toBe(1)
    expect(calls[0]!.url).toContain('https://bedrock-runtime-fips.us-gov-west-1.amazonaws.com/')
    expect(calls[0]!.auth).toContain('Credential=AKIAINJECTED/')
  })
  it('with an API key, sends it as a bearer token', async () => {
    const seen: string[] = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('authorization') ?? '')
      return new Response('{}', { status: 400 })
    }) as typeof fetch
    const model = createModel({ ...base, apiKey: 'bedrock-key-1', aws: { region: 'us-east-1', auth: 'api_key' } }, 'm', { fetchImpl })
    await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => {})
    expect(seen[0]).toBe('Bearer bedrock-key-1')
  })
})

describe('listModels for Bedrock', () => {
  const catalog = (over: Partial<BedrockCatalog> = {}): BedrockCatalog => ({
    foundationModels: async () => [
      { modelId: 'anthropic.claude-b', outputModalities: ['TEXT'], inferenceTypesSupported: ['ON_DEMAND'] },
      { modelId: 'amazon.titan-embed', outputModalities: ['EMBEDDING'], inferenceTypesSupported: ['ON_DEMAND'] },
      { modelId: 'anthropic.claude-profile-only', outputModalities: ['TEXT'], inferenceTypesSupported: ['INFERENCE_PROFILE'] },
      { modelId: 'anthropic.claude-a', outputModalities: ['TEXT'], inferenceTypesSupported: ['ON_DEMAND'] },
      { modelId: 'anthropic.claude-old', outputModalities: ['TEXT'], inferenceTypesSupported: ['ON_DEMAND'], lifecycle: 'LEGACY' },
    ],
    inferenceProfiles: async () => [{ inferenceProfileId: 'us.anthropic.claude-profile-only', status: 'ACTIVE' }, { inferenceProfileId: 'us.anthropic.claude-a', status: 'ACTIVE' }, { inferenceProfileId: 'us.anthropic.claude-a', status: 'ACTIVE' }],
    ...over,
  })
  const config: ProviderConfig = { ...base, aws: { region: 'us-east-1', auth: 'default_chain' } }

  it('offers text models that can be called directly, plus inference profiles, sorted and without repeats', async () => {
    expect(await listModels(config, fetch, { catalog: catalog() })).toEqual(['anthropic.claude-a', 'anthropic.claude-b', 'anthropic.claude-old', 'us.anthropic.claude-a', 'us.anthropic.claude-profile-only'])
  })
  it('says which permissions are missing when the identity may not list models', async () => {
    await expect(listModels(config, fetch, { catalog: catalog({ foundationModels: async () => { throw denied() } }) })).rejects.toThrow(/bedrock:ListFoundationModels.*bedrock:ListInferenceProfiles/s)
  })
  it('still lists direct models when only inference profiles may not be listed', async () => {
    expect(await listModels(config, fetch, { catalog: catalog({ inferenceProfiles: async () => { throw denied() } }) })).toEqual(['anthropic.claude-a', 'anthropic.claude-b', 'anthropic.claude-old'])
  })
})

describe('Bedrock refusals', () => {
  const err = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode })
  it('recognizes a model the account has no access to, and a model that needs an inference profile', () => {
    expect(isModelRefusal(err("You don't have access to the model with the specified model ID.", 403))).toBe(true)
    expect(isModelRefusal(err("Invocation of model ID anthropic.claude-x with on-demand throughput isn't supported. Retry your request with the ID or ARN of an inference profile that contains this model.", 400))).toBe(true)
    expect(isModelRefusal(err('The provided model identifier is invalid.', 400))).toBe(true)
  })
  it('does not take throttling or expired credentials for a refusal', () => {
    expect(isModelRefusal(err('Too many requests, please wait before trying again.', 429))).toBe(false)
    expect(isModelRefusal(err('The security token included in the request is expired', 403))).toBe(false)
  })
})

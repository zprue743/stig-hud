import { expect, test } from 'vitest'
import { listModels, probeProvider, type ProviderConfig } from '../src/providers'

/**
 * Calls the real Amazon Bedrock. Runs only where AWS_REGION and AWS credentials are present, and
 * spends two very small model calls. It has not been run by the project: no AWS account was available.
 */
const region = process.env.AWS_REGION
const hasIdentity = !!(process.env.AWS_ACCESS_KEY_ID || process.env.AWS_PROFILE || process.env.AWS_WEB_IDENTITY_TOKEN_FILE || process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI)

test.skipIf(!region || !hasIdentity)('Bedrock lists models for this identity and the first inference profile answers', async () => {
  const config: ProviderConfig = { id: 'it', kind: 'bedrock', name: 'Amazon Bedrock', aws: { region: region!, auth: 'default_chain' } }
  const models = await listModels(config)
  expect(models.length).toBeGreaterThan(0)
  const profile = models.find((m) => /^[a-z]{2,6}\./.test(m) && m.split('.').length > 2) ?? models[0]!
  const result = await probeProvider(config, profile)
  expect(result.reachable).toBe(true)
}, 90_000)

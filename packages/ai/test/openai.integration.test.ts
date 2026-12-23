import { expect, test } from 'vitest'
import { listModels, probeProvider, type ProviderConfig } from '../src/providers'

// Runs only where the development key is set. It makes two very small calls on the cheapest listed GPT model.
const key = process.env.ASTRA_STIG_KEY

test.skipIf(!key)('OpenAI answers, lists models and supports tools and structured output', async () => {
  const config: ProviderConfig = { id: 'dev', kind: 'openai', name: 'OpenAI', apiKey: key }
  const models = await listModels(config)
  const model = models.find((m) => m === 'gpt-6-luna') ?? models.find((m) => m.startsWith('gpt-'))
  expect(model, 'a gpt- model is listed for this key').toBeTruthy()
  const result = await probeProvider(config, model!)
  expect(result).toMatchObject({ reachable: true, toolCalling: true, structuredOutput: true })
}, 60_000)

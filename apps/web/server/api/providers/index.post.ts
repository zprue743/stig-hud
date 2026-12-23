import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'
import { PROVIDER_KINDS } from '@astra/ai'
import { addProvider } from '../../repos/providers'

const Body = z.object({
  kind: z.enum(PROVIDER_KINDS as [string, ...string[]]),
  name: z.string().trim().max(80).optional(),
  baseUrl: z.string().trim().max(500).optional(),
  apiKey: z.string().trim().max(500).optional(),
})

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const provider = await addProvider(db, { ...body, kind: body.kind as (typeof PROVIDER_KINDS)[number] })
  await audit(db, user.id, 'provider.added', provider.id, { kind: provider.kind, name: provider.name, keyLast4: provider.keyLast4 })
  await publish(db, { type: 'settings.changed', teamId: null, area: 'providers' })
  return provider
})

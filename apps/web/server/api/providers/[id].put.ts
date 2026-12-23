import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { updateProvider } from '../../repos/providers'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'
import { idParam } from '../../utils/scope'

const Body = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  baseUrl: z.string().trim().max(500).optional(),
  apiKey: z.string().trim().max(500).nullable().optional(),
})

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const { provider, keyChanged } = await updateProvider(db, idParam(event), body)
  await audit(db, user.id, keyChanged ? 'provider.key_changed' : 'provider.updated', provider.id, { name: provider.name, keyLast4: provider.keyLast4 })
  await publish(db, { type: 'settings.changed', teamId: null, area: 'providers' })
  return provider
})

import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { testProvider } from '../../../repos/providers'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { publish } from '../../../utils/bus'
import { idParam } from '../../../utils/scope'

const Body = z.object({ modelId: z.string().trim().min(1).max(200).optional() })

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const id = idParam(event)
  const result = await testProvider(db, id, body.modelId)
  await audit(db, user.id, 'provider.tested', id, { modelId: body.modelId ?? null, reachable: result.reachable })
  await publish(db, { type: 'settings.changed', teamId: null, area: 'providers' })
  return result
})

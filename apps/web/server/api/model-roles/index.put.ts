import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { listRoles, ROLES, setRole } from '../../repos/providers'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'

const Body = z.object({
  role: z.enum(ROLES),
  providerConfigId: z.uuid().nullable(),
  modelId: z.string().trim().min(1).max(200).optional(),
})

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  await setRole(db, body.role, body.providerConfigId, body.modelId)
  await audit(db, user.id, body.providerConfigId ? 'model_role.set' : 'model_role.cleared', body.role, { providerConfigId: body.providerConfigId, modelId: body.modelId ?? null })
  await publish(db, { type: 'settings.changed', teamId: null, area: 'providers' })
  return { roles: await listRoles(db) }
})

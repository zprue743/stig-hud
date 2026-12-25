import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { updateTeam } from '../../../repos/teams'
import { definePolicy } from '../../../utils/access'
import { idParam } from '../../../utils/scope'
import { audit } from '../../../utils/audit'
import { publish } from '../../../utils/bus'

const Body = z.object({ name: z.string().trim().min(1).max(80).optional(), archived: z.boolean().optional(), monthlyTokenLimit: z.number().int().min(0).nullable().optional() })

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const team = await updateTeam(db, idParam(event), body)
  await audit(db, user.id, 'team.updated', team.name, { changed: Object.keys(body) }, team.id)
  await publish(db, { type: 'settings.changed', teamId: null, area: 'roles' })
  return team
})

import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { addGrant } from '../../../repos/grants'
import { getTeam } from '../../../repos/teams'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { publish } from '../../../utils/bus'

const Body = z.object({ userId: z.uuid(), teamId: z.uuid().nullable(), role: z.enum(['report_reader', 'viewer', 'reviewer', 'lead']) })

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  if (body.teamId) await getTeam(db, body.teamId)
  const id = await addGrant(db, { ...body, grantedBy: user.id })
  await audit(db, user.id, 'grant.added', body.userId, { role: body.role, allTeams: body.teamId === null }, body.teamId)
  await publish(db, { type: 'settings.changed', teamId: null, area: 'roles' })
  return { id }
})

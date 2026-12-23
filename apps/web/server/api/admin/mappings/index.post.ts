import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { addMapping } from '../../../repos/grants'
import { getTeam } from '../../../repos/teams'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { publish } from '../../../utils/bus'

const Body = z.object({ groupPath: z.string().trim().min(1).max(300), teamId: z.uuid().nullable(), role: z.enum(['report_reader', 'viewer', 'reviewer', 'lead', 'admin']) })

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  if (body.teamId) await getTeam(db, body.teamId)
  const id = await addMapping(db, body)
  await audit(db, user.id, 'mapping.added', body.groupPath, { role: body.role }, body.teamId)
  await publish(db, { type: 'settings.changed', teamId: null, area: 'roles' })
  return { id }
})

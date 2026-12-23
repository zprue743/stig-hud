import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { createTeam } from '../../../repos/teams'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'

const Body = z.object({ name: z.string().trim().min(1).max(80) })

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const team = await createTeam(db, body.name)
  await audit(db, user.id, 'team.created', team.name, {}, team.id)
  return team
})

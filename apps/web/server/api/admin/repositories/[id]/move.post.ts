import { getRouterParam, readValidatedBody } from 'h3'
import { z } from 'zod'
import { moveRepository } from '../../../../repos/teams'
import { definePolicy } from '../../../../utils/access'
import { audit } from '../../../../utils/audit'

const Body = z.object({ teamId: z.uuid() })

export default definePolicy('repository.move', async (event, { db, user }) => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await readValidatedBody(event, Body.parse)
  const moved = await moveRepository(db, id, body.teamId)
  await audit(db, user.id, 'repository.moved', moved.fullPath, { repositoryId: id, fromTeamId: moved.fromTeamId, toTeamId: body.teamId }, body.teamId)
  return { ok: true }
})

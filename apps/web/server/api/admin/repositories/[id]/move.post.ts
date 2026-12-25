import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { moveRepository } from '../../../../repos/teams'
import { definePolicy } from '../../../../utils/access'
import { idParam } from '../../../../utils/scope'
import { audit } from '../../../../utils/audit'
import { publish } from '../../../../utils/bus'

const Body = z.object({ teamId: z.uuid() })

export default definePolicy('repository.move', async (event, { db, user }) => {
  const id = idParam(event)
  const body = await readValidatedBody(event, Body.parse)
  const moved = await moveRepository(db, id, body.teamId)
  await audit(db, user.id, 'repository.moved', moved.fullPath, { repositoryId: id, fromTeamId: moved.fromTeamId, toTeamId: body.teamId }, body.teamId)
  await publish(db, { type: 'repository.changed', teamId: moved.fromTeamId, repositoryId: id })
  await publish(db, { type: 'repository.changed', teamId: body.teamId, repositoryId: id })
  return { ok: true }
})

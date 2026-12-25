import { deleteRepository } from '../../repos/teams'
import { definePolicy, teamOfRepository } from '../../utils/access'
import { idParam } from '../../utils/scope'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'

export default definePolicy('repository.connect', async (event, { db, user, access, requireTeam }) => {
  const id = idParam(event)
  const teamId = await teamOfRepository(db, id, access)
  requireTeam(teamId)
  await deleteRepository(db, id)
  await audit(db, user.id, 'repository.removed', id, {}, teamId)
  await publish(db, { type: 'repository.changed', teamId, repositoryId: id })
  return { ok: true }
})

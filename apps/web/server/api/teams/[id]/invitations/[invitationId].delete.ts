import { removeInvitation } from '../../../../repos/grants'
import { definePolicy } from '../../../../utils/access'
import { idParam } from '../../../../utils/scope'
import { audit } from '../../../../utils/audit'
import { publish } from '../../../../utils/bus'

export default definePolicy('team.manage', async (event, { db, user, requireTeam }) => {
  const teamId = idParam(event)
  requireTeam(teamId)
  const id = idParam(event, 'invitationId')
  await removeInvitation(db, id, teamId)
  await audit(db, user.id, 'invitation.removed', id, {}, teamId)
  await publish(db, { type: 'settings.changed', teamId: null, area: 'roles' })
  return { ok: true }
})

import { getRouterParam } from 'h3'
import { removeInvitation } from '../../../../repos/grants'
import { definePolicy } from '../../../../utils/access'
import { audit } from '../../../../utils/audit'

export default definePolicy('team.manage', async (event, { db, user, requireTeam }) => {
  const teamId = getRouterParam(event, 'id') ?? ''
  requireTeam(teamId)
  const id = getRouterParam(event, 'invitationId') ?? ''
  await removeInvitation(db, id, teamId)
  await audit(db, user.id, 'invitation.removed', id, {}, teamId)
  return { ok: true }
})

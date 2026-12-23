import { getRouterParam } from 'h3'
import { removeGrant } from '../../../../repos/grants'
import { definePolicy } from '../../../../utils/access'
import { audit } from '../../../../utils/audit'

export default definePolicy('team.manage', async (event, { db, user, requireTeam }) => {
  const teamId = getRouterParam(event, 'id') ?? ''
  requireTeam(teamId)
  const g = await removeGrant(db, getRouterParam(event, 'grantId') ?? '', teamId)
  await audit(db, user.id, 'grant.removed', g.userId, { role: g.role }, teamId)
  return { ok: true }
})

import { getRouterParam } from 'h3'
import { removeGrant } from '../../../repos/grants'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const g = await removeGrant(db, getRouterParam(event, 'id') ?? '')
  await audit(db, user.id, 'grant.removed', g.userId, { role: g.role }, g.teamId)
  return { ok: true }
})

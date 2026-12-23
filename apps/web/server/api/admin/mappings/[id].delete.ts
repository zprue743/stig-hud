import { getRouterParam } from 'h3'
import { removeMapping } from '../../../repos/grants'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const m = await removeMapping(db, getRouterParam(event, 'id') ?? '')
  await audit(db, user.id, 'mapping.removed', m.groupPath, { role: m.role }, m.teamId)
  return { ok: true }
})

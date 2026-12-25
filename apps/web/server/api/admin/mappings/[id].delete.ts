import { removeMapping } from '../../../repos/grants'
import { definePolicy } from '../../../utils/access'
import { idParam } from '../../../utils/scope'
import { audit } from '../../../utils/audit'
import { publish } from '../../../utils/bus'

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const m = await removeMapping(db, idParam(event))
  await audit(db, user.id, 'mapping.removed', m.groupPath, { role: m.role }, m.teamId)
  await publish(db, { type: 'settings.changed', teamId: null, area: 'roles' })
  return { ok: true }
})

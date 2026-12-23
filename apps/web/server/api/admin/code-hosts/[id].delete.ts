import { removeCodeHost } from '../../../repos/codehosts'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { idParam } from '../../../utils/scope'

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const host = await removeCodeHost(db, idParam(event))
  await audit(db, user.id, 'code_host.removed', host.id, { kind: host.kind, name: host.name })
  return { ok: true }
})

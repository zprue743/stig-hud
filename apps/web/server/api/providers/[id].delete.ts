import { removeProvider } from '../../repos/providers'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'
import { idParam } from '../../utils/scope'

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const provider = await removeProvider(db, idParam(event))
  await audit(db, user.id, 'provider.removed', provider.id, { kind: provider.kind, name: provider.name })
  await publish(db, { type: 'settings.changed', teamId: null, area: 'providers' })
  return { ok: true }
})

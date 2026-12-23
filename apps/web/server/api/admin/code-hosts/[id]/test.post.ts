import { testCodeHost } from '../../../../repos/codehosts'
import { definePolicy } from '../../../../utils/access'
import { audit } from '../../../../utils/audit'
import { idParam } from '../../../../utils/scope'

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const host = await testCodeHost(db, idParam(event))
  await audit(db, user.id, 'code_host.tested', host.id, { read: host.capabilities.read ?? false })
  return host
})

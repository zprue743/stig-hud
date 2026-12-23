import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { updateCodeHost } from '../../../repos/codehosts'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { idParam } from '../../../utils/scope'

const Body = z.object({ name: z.string().trim().min(1).max(80).optional(), token: z.string().trim().min(1).max(500).optional() })

/** Renames a connection or replaces its token. Connected repositories are kept. */
export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const { host, credentialsChanged } = await updateCodeHost(db, idParam(event), body)
  await audit(db, user.id, credentialsChanged ? 'code_host.credentials_changed' : 'code_host.updated', host.id, { name: host.name })
  return host
})

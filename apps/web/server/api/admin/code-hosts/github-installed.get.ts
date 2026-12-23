import { getValidatedQuery, sendRedirect } from 'h3'
import { z } from 'zod'
import { claimInstallation } from '../../../repos/codehosts'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'

const Query = z.object({ installation_id: z.coerce.number().int().positive() })

/** The host sends the admin back here after installing the App on an account or organization. */
export default definePolicy('installation.manage', async (event, { db, user }) => {
  const q = await getValidatedQuery(event, Query.parse)
  const host = await claimInstallation(db, q.installation_id)
  if (host) await audit(db, user.id, 'code_host.installed', host.id, { read: host.capabilities.read ?? false })
  return sendRedirect(event, host ? '/admin/code-hosts?installed=1' : '/admin/code-hosts?installed=0')
})

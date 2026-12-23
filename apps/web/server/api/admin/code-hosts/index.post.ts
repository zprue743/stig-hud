import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { addTokenHost, KINDS } from '../../../repos/codehosts'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'

const Body = z.object({
  kind: z.enum(KINDS),
  name: z.string().trim().min(1).max(80),
  baseUrl: z.url().max(500),
  token: z.string().trim().min(1).max(500),
})

/** Adds a connection that uses an access token. It is tested first; one that cannot read code is not saved. */
export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const host = await addTokenHost(db, body)
  await audit(db, user.id, 'code_host.added', host.id, { kind: host.kind, name: host.name, baseUrl: host.baseUrl, authKind: host.authKind })
  return host
})

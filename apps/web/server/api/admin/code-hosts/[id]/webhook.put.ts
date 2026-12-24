import { readValidatedBody, setResponseHeader } from 'h3'
import { z } from 'zod'
import { setSigningToken, webhookDetails } from '../../../../repos/triggers'
import { definePolicy } from '../../../../utils/access'
import { audit } from '../../../../utils/audit'
import { idParam } from '../../../../utils/scope'

const Body = z.strictObject({ signingToken: z.string().trim().max(500).regex(/^(whsec_[A-Za-z0-9+/=_-]+)?$/, 'A signing token starts with whsec_.') })

/** Saves, or with an empty value removes, the signing token GitLab shows for the webhook. Once saved, deliveries must be signed with it. */
export default definePolicy('installation.manage', async (event, ctx) => {
  const id = idParam(event)
  const b = await readValidatedBody(event, Body.parse)
  await setSigningToken(ctx.db, id, b.signingToken)
  await audit(ctx.db, ctx.user.id, 'code_host.signing_token', id, { set: !!b.signingToken })
  setResponseHeader(event, 'cache-control', 'no-store')
  return webhookDetails(ctx.db, id)
})

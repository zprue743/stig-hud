import { revokeToken } from '../../repos/tokens'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { ForbiddenError } from '../../utils/errors'
import { idParam } from '../../utils/scope'

/** Revokes one of the caller's own tokens. It stops working at once. */
export default definePolicy('signed_in', async (event, ctx) => {
  if (ctx.viaToken) throw new ForbiddenError('Sign in to ASTRA to manage tokens. A token cannot revoke one.')
  const id = idParam(event)
  await revokeToken(ctx.db, ctx.user.id, id)
  await audit(ctx.db, ctx.user.id, 'token.revoked', id, {})
  return { ok: true }
})

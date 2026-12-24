import { listTokens } from '../../repos/tokens'
import { definePolicy } from '../../utils/access'

/** The caller's own API tokens that still work, without their values. */
export default definePolicy('signed_in', (_event, ctx) => listTokens(ctx.db, ctx.user.id))

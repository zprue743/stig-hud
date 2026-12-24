import { recheckFix } from '../../../repos/fixes'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { fixScope, idParam } from '../../../utils/scope'

/** Runs the re-check of a kept draft again. The draft itself is not touched. */
export default definePolicy('fix.draft', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await fixScope(ctx, id)
  await recheckFix(ctx.db, id)
  await audit(ctx.db, ctx.user.id, 'fix.rechecked', id, {}, teamId)
  return { ok: true }
})

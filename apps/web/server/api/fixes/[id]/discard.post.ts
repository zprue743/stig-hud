import { discardFix } from '../../../repos/fixes'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { fixScope, idParam } from '../../../utils/scope'

/** Sets a draft aside. Nothing was written anywhere, so there is nothing to undo. */
export default definePolicy('fix.draft', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await fixScope(ctx, id)
  await discardFix(ctx.db, id)
  await audit(ctx.db, ctx.user.id, 'fix.discarded', id, {}, teamId)
  return { ok: true }
})

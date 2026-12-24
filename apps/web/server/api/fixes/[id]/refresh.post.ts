import { refreshFixRequest } from '../../../repos/fixes'
import { definePolicy } from '../../../utils/access'
import { fixScope, idParam } from '../../../utils/scope'

/** Asks the code host whether the opened request has merged or closed, and returns the fix. */
export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await fixScope(ctx, id)
  return refreshFixRequest(ctx.db, id)
})

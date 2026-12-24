import { getFix } from '../../../repos/fixes'
import { definePolicy } from '../../../utils/access'
import { NotFoundError } from '../../../utils/errors'
import { fixScope, idParam } from '../../../utils/scope'

/** One fix with its changes, for the review screen. */
export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await fixScope(ctx, id)
  const fix = await getFix(ctx.db, id)
  if (!fix) throw new NotFoundError()
  return fix
})

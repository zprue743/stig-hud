import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { listScanEvents } from '../../../repos/scans'
import { definePolicy } from '../../../utils/access'
import { idParam, scanScope } from '../../../utils/scope'

const Query = z.object({ after: z.coerce.number().int().min(0).default(0) })

/**
 * A scan's activity after event number `after`. The page asks again whenever the live stream says
 * the scan moved, passing the last number it has, so nothing is missed across a reconnect.
 */
export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await scanScope(ctx, id)
  const q = await getValidatedQuery(event, Query.parse)
  return listScanEvents(ctx.db, id, q.after)
})

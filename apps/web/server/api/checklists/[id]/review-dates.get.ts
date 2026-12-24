import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { planReviewSpread } from '../../../repos/reports'
import { definePolicy } from '../../../utils/access'
import { checklistScope, idParam } from '../../../utils/scope'

const Query = z.object({ max: z.coerce.number().int().min(1).max(500).optional() })

/** The plan for evening out review dates, shown for confirmation. Nothing changes until the moves are posted back. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  await checklistScope(ctx, id)
  const q = await getValidatedQuery(event, Query.parse)
  return planReviewSpread(ctx.db, id, q.max ?? null)
})

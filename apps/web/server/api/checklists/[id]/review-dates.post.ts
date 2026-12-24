import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { moveReviewDates } from '../../../repos/reports'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { actorIn, checklistScope, idParam } from '../../../utils/scope'

const Body = z.object({ moves: z.array(z.object({ groupId: z.string().regex(/^V-\d+$/), newDueAt: z.iso.datetime() })).min(1).max(500) })

/** Moves the re-review dates of some answers earlier, to even out a heavy month. Nothing is ever moved later. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await checklistScope(ctx, id)
  const b = await readValidatedBody(event, Body.parse)
  const moved = await moveReviewDates(ctx.db, id, b.moves, actorIn(ctx, teamId))
  await audit(ctx.db, ctx.user.id, 'review_dates.moved', id, { moved }, teamId)
  return { moved }
})

import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { setDecisionFlag } from '../../../repos/reports'
import { definePolicy } from '../../../utils/access'
import { actorIn, idParam, itemScope } from '../../../utils/scope'

const Body = z.object({ needsDecision: z.boolean(), reason: z.string().trim().max(500).default('') })
  .refine((b) => !b.needsDecision || b.reason.length > 0, { path: ['reason'], message: 'Say in one line what the decision is.' })

/** A reviewer tags an item as blocked on a decision from leadership, or clears the tag. It appears in the report with its reason. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await itemScope(ctx, id)
  const b = await readValidatedBody(event, Body.parse)
  await setDecisionFlag(ctx.db, id, b, actorIn(ctx, teamId))
  return { ok: true }
})

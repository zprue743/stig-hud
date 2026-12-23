import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { rejectProposal } from '../../../repos/proposals'
import { definePolicy } from '../../../utils/access'
import { actorIn, idParam, proposalScope } from '../../../utils/scope'

const Body = z.object({ reason: z.string().max(2000).optional() })

/** A reviewer turns a proposal down. The item stays as it was. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await proposalScope(ctx, id)
  const b = await readValidatedBody(event, Body.parse)
  await rejectProposal(ctx.db, id, actorIn(ctx, teamId), b.reason)
  return { ok: true }
})

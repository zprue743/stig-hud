import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { acceptProposal } from '../../../repos/proposals'
import { definePolicy } from '../../../utils/access'
import { actorIn, idParam, proposalScope } from '../../../utils/scope'

const Body = z.object({
  findingDetails: z.string().max(50_000).optional(),
  comments: z.string().max(50_000).optional(),
  /** Required to accept Not a finding on a CAT I rule. */
  confirmCatI: z.boolean().optional(),
})

/** A reviewer accepts what a scan proposed, with or without edits. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await proposalScope(ctx, id)
  const b = await readValidatedBody(event, Body.parse)
  await acceptProposal(ctx.db, id, actorIn(ctx, teamId), { findingDetails: b.findingDetails, comments: b.comments }, { confirmCatI: b.confirmCatI })
  return { ok: true }
})

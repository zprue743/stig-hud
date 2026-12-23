import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { bulkAccept } from '../../repos/proposals'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { actorIn, checklistScope } from '../../utils/scope'

const Body = z.object({ checklistId: z.uuid(), /** Required when CAT I rules would be marked Not applicable. */ confirm: z.boolean().optional() })

/** Accepts every high-confidence proposal of a checklist at once. The ones that need a person are skipped and listed. */
export default definePolicy('item.decide', async (event, ctx) => {
  const b = await readValidatedBody(event, Body.parse)
  const { teamId } = await checklistScope(ctx, b.checklistId)
  const out = await bulkAccept(ctx.db, b.checklistId, actorIn(ctx, teamId), { confirm: b.confirm })
  await audit(ctx.db, ctx.user.id, 'proposals.bulk_accepted', b.checklistId, { accepted: out.accepted.length, skipped: out.skipped.length }, teamId)
  return out
})

import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { startFix } from '../../repos/fixes'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { repositoryScope } from '../../utils/scope'

const Body = z.object({
  repositoryId: z.uuid(),
  /** The Open items to fix together, by rule group ID. */
  groupIds: z.array(z.string().regex(/^V-\d+$/)).min(1).max(10),
  /** What the person wants the model to keep in mind. */
  guidance: z.string().max(4000).optional(),
})

/** Queues a draft fix for accepted findings. Drafting changes nothing in the repository or the checklist. */
export default definePolicy('fix.draft', async (event, ctx) => {
  const b = await readValidatedBody(event, Body.parse)
  const teamId = await repositoryScope(ctx, b.repositoryId)
  const id = await startFix(ctx.db, b, ctx.user.id)
  await audit(ctx.db, ctx.user.id, 'fix.started', id, { repositoryId: b.repositoryId, groupIds: b.groupIds }, teamId)
  return { id }
})

import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { redraftFix } from '../../../repos/fixes'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { fixScope, idParam } from '../../../utils/scope'

const Body = z.object({ guidance: z.string().max(4000).default('') })

/** Throws the draft away and drafts again with new guidance. */
export default definePolicy('fix.draft', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await fixScope(ctx, id)
  const b = await readValidatedBody(event, Body.parse)
  await redraftFix(ctx.db, id, b.guidance)
  await audit(ctx.db, ctx.user.id, 'fix.redrafted', id, {}, teamId)
  return { ok: true }
})

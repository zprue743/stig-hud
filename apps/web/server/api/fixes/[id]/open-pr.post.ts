import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { openFixRequest } from '../../../repos/fixes'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { fixScope, idParam } from '../../../utils/scope'

const Body = z.object({ evenIfUnconfirmed: z.boolean().default(false) })

/** Opens the draft as a pull or merge request. The checklist item keeps its status. */
export default definePolicy('fix.draft', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await fixScope(ctx, id)
  const b = await readValidatedBody(event, (x) => Body.parse(x ?? {}))
  const fix = await openFixRequest(ctx.db, id, b)
  await audit(ctx.db, ctx.user.id, 'fix.opened', id, { number: fix.prNumber, url: fix.prUrl, evenIfUnconfirmed: b.evenIfUnconfirmed }, teamId)
  return fix
})

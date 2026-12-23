import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { upgradeChecklist } from '../../../repos/checklists'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { checklistScope, idParam } from '../../../utils/scope'

const Body = z.object({ toVersionId: z.uuid() })

/** Moves the checklist to another release of its STIG. The old one is kept, archived. */
export default definePolicy('checklist.import', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await checklistScope(ctx, id)
  const { toVersionId } = await readValidatedBody(event, Body.parse)
  const newId = await upgradeChecklist(ctx.db, id, toVersionId, ctx.user.id)
  await audit(ctx.db, ctx.user.id, 'checklist.upgraded', newId, { from: id, toVersionId }, teamId)
  return { id: newId }
})

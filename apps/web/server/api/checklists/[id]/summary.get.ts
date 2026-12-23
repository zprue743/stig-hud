import { checklistSummary } from '../../../repos/checklists'
import { definePolicy } from '../../../utils/access'
import { checklistScope, idParam } from '../../../utils/scope'

export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await checklistScope(ctx, id)
  return checklistSummary(ctx.db, id)
})

import { pendingWithEvidence } from '../../../repos/proposals'
import { definePolicy } from '../../../utils/access'
import { checklistScope, idParam } from '../../../utils/scope'

/** The scan proposals of a checklist that wait for a person's review, with the code each one cites. */
export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await checklistScope(ctx, id)
  return pendingWithEvidence(ctx.db, id)
})

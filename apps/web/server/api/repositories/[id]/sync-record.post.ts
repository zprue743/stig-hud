import { syncRecord } from '../../../repos/record'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { idParam, repositoryScope } from '../../../utils/scope'

/** Opens a pull or merge request that brings the record in the repository up to the checklist as it stands. */
export default definePolicy('fix.draft', async (event, ctx) => {
  const id = idParam(event)
  const teamId = await repositoryScope(ctx, id)
  const opened = await syncRecord(ctx.db, id)
  await audit(ctx.db, ctx.user.id, 'record.synced', id, { number: opened.number, url: opened.url }, teamId)
  return opened
})

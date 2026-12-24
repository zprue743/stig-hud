import { repositorySettings } from '../../../repos/triggers'
import { definePolicy } from '../../../utils/access'
import { idParam, repositoryScope } from '../../../utils/scope'

/** What starts a scan of this repository without a person, and whether it keeps a record in the repository. */
export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await repositoryScope(ctx, id)
  return repositorySettings(ctx.db, id)
})

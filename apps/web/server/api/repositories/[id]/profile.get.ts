import { getProfile } from '../../../repos/profiles'
import { definePolicy } from '../../../utils/access'
import { idParam, repositoryScope } from '../../../utils/scope'

/** The system profile: what the system is, and the facts that decide which rules apply. */
export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await repositoryScope(ctx, id)
  return getProfile(ctx.db, id)
})

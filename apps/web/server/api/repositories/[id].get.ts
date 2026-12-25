import { getRepository } from '../../repos/teams'
import { definePolicy } from '../../utils/access'
import { idParam } from '../../utils/scope'

export default definePolicy('signed_in', async (event, { db, access, teamIds }) => {
  const repo = await getRepository(db, idParam(event), teamIds())
  return { ...repo, role: access.teams[repo.teamId]! }
})

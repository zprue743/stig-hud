import { getRouterParam } from 'h3'
import { getRepository } from '../../repos/teams'
import { definePolicy } from '../../utils/access'

export default definePolicy('signed_in', async (event, { db, access, teamIds }) => {
  const repo = await getRepository(db, getRouterParam(event, 'id') ?? '', teamIds())
  return { ...repo, role: access.teams[repo.teamId]! }
})

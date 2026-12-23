import { listTeams, listRepositories } from '../../../repos/teams'
import { definePolicy } from '../../../utils/access'

export default definePolicy('installation.manage', async (_event, { db }) => {
  const teams = await listTeams(db)
  return listRepositories(db, teams.map((t) => t.id))
})

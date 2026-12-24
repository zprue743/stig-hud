import { checklistProgress, listRepositories } from '../../repos/teams'
import { definePolicy } from '../../utils/access'

/** The repository switcher and list: repositories of the caller's teams only, each with how far its checklist has come. */
export default definePolicy('signed_in', async (_event, { db, access, teamIds }) => {
  const rows = await listRepositories(db, teamIds())
  const progress = await checklistProgress(db, rows.map((r) => r.id))
  return rows.map((r) => ({ ...r, role: access.teams[r.teamId]!, checklist: progress.get(r.id) ?? null }))
})

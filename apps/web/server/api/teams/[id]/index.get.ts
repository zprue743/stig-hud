import { teamPage } from '../../../repos/grants'
import { getTeam, type TeamSettings } from '../../../repos/teams'
import { definePolicy } from '../../../utils/access'
import { idParam } from '../../../utils/scope'
import { authMode } from '../../../utils/config'

/** The team page: its people, invitations, group mappings and repositories. For the team's lead and admins. */
export default definePolicy('team.manage', async (event, { db, requireTeam }) => {
  const id = idParam(event)
  requireTeam(id)
  const team = await getTeam(db, id)
  return {
    team: { id: team.id, name: team.name, managedByFile: team.managedByFile, monthlyTokenLimit: team.monthlyTokenLimit, settings: team.settings as TeamSettings },
    authMode: authMode(),
    ...(await teamPage(db, id)),
  }
})

import { listTeams } from '../../../repos/teams'
import { definePolicy } from '../../../utils/access'

export default definePolicy('installation.manage', async (_event, { db }) => listTeams(db, { includeArchived: true }))

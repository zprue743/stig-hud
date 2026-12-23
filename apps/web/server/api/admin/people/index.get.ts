import { listPeople } from '../../../repos/grants'
import { definePolicy } from '../../../utils/access'

export default definePolicy('installation.manage', async (_event, { db }) => (await listPeople(db)).people)

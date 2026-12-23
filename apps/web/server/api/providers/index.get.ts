import { listProviders } from '../../repos/providers'
import { definePolicy } from '../../utils/access'

export default definePolicy('installation.manage', async (_event, { db }) => ({ providers: await listProviders(db) }))

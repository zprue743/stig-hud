import { listVersions } from '../../repos/catalog'
import { lastChecks, releaseChecks } from '../../repos/catalog-checks'
import { definePolicy } from '../../utils/access'
import { enabledSources } from '../../utils/stig-sources'

export default definePolicy('library.read', async (_event, { db }) => {
  const [versions, checks, lastChecked] = await Promise.all([listVersions(db), releaseChecks(db), lastChecks(db)])
  return { versions, checks, lastChecked, sources: enabledSources() }
})

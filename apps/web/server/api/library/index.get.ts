import { desc } from 'drizzle-orm'
import { catalogChecks } from '../../db/schema'
import { listVersions } from '../../repos/catalog'
import { definePolicy } from '../../utils/access'
import { enabledSources } from '../../utils/stig-sources'

export default definePolicy('library.read', async (_event, { db }) => {
  const [versions, checks] = await Promise.all([
    listVersions(db),
    db.select().from(catalogChecks).orderBy(desc(catalogChecks.at)).limit(10),
  ])
  return {
    versions,
    checks: checks.map((c) => ({ id: c.id, source: c.source, at: c.at, result: c.result, detail: c.detail })),
    sources: enabledSources(),
  }
})

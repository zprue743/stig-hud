import { desc } from 'drizzle-orm'
import { getDb } from '../../db/client'
import { catalogChecks } from '../../db/schema'
import { listVersions } from '../../repos/catalog'
import { enabledSources } from '../../utils/stig-sources'

export default defineEventHandler(async () => {
  const db = getDb()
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

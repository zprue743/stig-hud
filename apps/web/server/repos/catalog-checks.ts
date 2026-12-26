import { desc, eq, max, ne } from 'drizzle-orm'
import type { Db } from '../db/client'
import { catalogChecks } from '../db/schema'

/** The checks that brought in a new release, newest first. */
export async function releaseChecks(db: Db) {
  return db
    .select({ id: catalogChecks.id, source: catalogChecks.source, at: catalogChecks.at, detail: catalogChecks.detail })
    .from(catalogChecks)
    .where(eq(catalogChecks.result, 'new_version'))
    .orderBy(desc(catalogChecks.at))
    .limit(10)
}

/** How the latest check of each source went, and when that source last answered (null when it never has). */
export async function lastChecks(db: Db) {
  const [latest, answered] = await Promise.all([
    db
      .selectDistinctOn([catalogChecks.source], { source: catalogChecks.source, at: catalogChecks.at, result: catalogChecks.result, detail: catalogChecks.detail })
      .from(catalogChecks)
      .orderBy(catalogChecks.source, desc(catalogChecks.at)),
    db
      .select({ source: catalogChecks.source, at: max(catalogChecks.at) })
      .from(catalogChecks)
      .where(ne(catalogChecks.result, 'error'))
      .groupBy(catalogChecks.source),
  ])
  return latest.map((c) => ({ ...c, answeredAt: answered.find((a) => a.source === c.source)?.at ?? null }))
}

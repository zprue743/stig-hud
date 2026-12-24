import { listVersions } from '../repos/catalog'
import { definePublic } from '../utils/access'

/**
 * For container and load-balancer checks. It answers only when the database does, and names the
 * newest release of each STIG in the catalog, which is public information. Nothing else about the installation.
 */
export default definePublic(async (_event, db) => {
  const catalog: Record<string, string> = {}
  // Versions come newest first within each STIG, so the first one seen is the one to report.
  for (const v of await listVersions(db)) catalog[v.slug] ??= `V${v.version}R${v.release}`
  return { ok: true, catalog }
})

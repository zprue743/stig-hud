import { getDb } from '../db/client'
import { runCatalogCheck } from '../jobs/catalog-check'
import { scheduleJob, startBoss, stopBoss } from '../jobs/boss'
import { listVersions } from '../repos/catalog'
import { runMigrations } from '../utils/migrate'
import { sourcesForPack } from '../utils/stig-sources'
import { createBundledSource } from '../jobs/catalog-check'
import { readPackMeta } from '../utils/pack'
import { enabledSources } from '../utils/stig-sources'

/**
 * Start-up work: migrate, load the bundled STIG release into an empty catalog, start the job queue
 * and schedule the nightly catalog check. Skipped when there is no database (for example during a build).
 */
export default defineNitroPlugin(async (nitro) => {
  if (import.meta.prerender || !process.env.DATABASE_URL || process.env.ASTRA_SKIP_STARTUP === '1') return
  const db = getDb()
  await runMigrations(db)

  if ((await listVersions(db, 'asd')).length === 0 && enabledSources().includes('bundled')) {
    const r = await runCatalogCheck(db, 'asd', [createBundledSource(readPackMeta('asd').catalogDir)])
    console.info(`[catalog] first start: ${r.result}, ${r.versionIds.length} release(s) imported`)
  }

  const boss = await startBoss(process.env.DATABASE_URL)
  await scheduleJob(boss, 'catalog-check', '0 2 * * *', async () => {
    const r = await runCatalogCheck(db, 'asd', sourcesForPack('asd'))
    console.info(`[catalog] nightly check: ${r.result}`)
  })
  nitro.hooks.hook('close', stopBoss)
})

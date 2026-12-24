import { getDb } from '../db/client'
import { runCatalogCheck } from '../jobs/catalog-check'
import { scheduleJob, startBoss, stopBoss } from '../jobs/boss'
import { runFixJob } from '../jobs/fix'
import { failInterruptedFixes, FIX_QUEUE } from '../repos/fixes'
import { checkBranches, checkFixRequests, weeklyScans } from '../repos/triggers'
import { listVersions } from '../repos/catalog'
import { runMigrations } from '../utils/migrate'
import { sourcesForPack } from '../utils/stig-sources'
import { createBundledSource } from '../jobs/catalog-check'
import { readPackMeta } from '../utils/pack'
import { enabledSources } from '../utils/stig-sources'
import { flagDueReviews } from '../repos/checklists'
import { applyAccessFile } from '../utils/access-file'
import { refreshAllProviders, seedBedrock } from '../repos/providers'
import { writeSnapshots } from '../repos/reports'
import { startBus, stopBus } from '../utils/bus'
import { runScanJob } from '../jobs/scan'
import { resumeInterruptedScans, SCAN_QUEUE } from '../repos/scans'
import { configProblems } from '../utils/config'

/**
 * Start-up work: check the configuration, migrate, apply the access file, load the bundled STIG release into an empty catalog, start the job queue
 * and schedule the nightly catalog check. Skipped when there is no database (for example during a build).
 */
export default defineNitroPlugin(async (nitro) => {
  if (import.meta.prerender || !process.env.DATABASE_URL || process.env.ASTRA_SKIP_STARTUP === '1') return
  const db = getDb()
  await runMigrations(db)

  // Access defined as configuration (spec 5A.6). A bad file stops the start rather than running with the wrong access.
  let hasFileAdminGroup = false
  const accessFile = process.env.ASTRA_ACCESS_FILE?.trim()
  if (accessFile) {
    const r = await applyAccessFile(db, accessFile)
    hasFileAdminGroup = r.hasAdminGroup
    console.info(`[access] applied ${accessFile}: ${r.teamsCreated} team(s) created, ${r.mappingsAdded} mapping(s) added, ${r.mappingsRemoved} removed`)
  }
  if (await seedBedrock(db)) console.info('[providers] Amazon Bedrock added from ASTRA_BEDROCK_REGION, signing in with this server\'s AWS identity')
  const problems = configProblems(process.env, hasFileAdminGroup)
  if (problems.length) throw new Error(`ASTRA cannot start:\n- ${problems.join('\n- ')}`)
  if (process.env.ASTRA_AUTH_MODE === 'dev') console.warn('[auth] ASTRA_AUTH_MODE=dev: anyone who can reach this site can sign in by typing a name. Do not use this on a shared host.')

  if ((await listVersions(db, 'asd')).length === 0 && enabledSources().includes('bundled')) {
    const r = await runCatalogCheck(db, 'asd', [createBundledSource(readPackMeta('asd').catalogDir)])
    console.info(`[catalog] first start: ${r.result}, ${r.versionIds.length} release(s) imported`)
  }

  const boss = await startBoss(process.env.DATABASE_URL)
  await scheduleJob(boss, 'catalog-check', '0 2 * * *', async () => {
    const r = await runCatalogCheck(db, 'asd', sourcesForPack('asd'))
    console.info(`[catalog] nightly check: ${r.result}`)
  })
  await scheduleJob(boss, 'review-due', '15 2 * * *', async () => {
    const n = await flagDueReviews(db, new Date())
    if (n) console.info(`[reviews] ${n} answer(s) are past their review date and were flagged`)
  })
  await scheduleJob(boss, 'provider-models', '30 2 * * *', async () => {
    const r = await refreshAllProviders(db)
    if (r.refreshed + r.failed) console.info(`[providers] model lists refreshed for ${r.refreshed} provider(s), ${r.failed} did not answer`)
  })
  // Just after midnight UTC, the day that has ended gets its snapshot: what was true at the close of that day.
  await scheduleJob(boss, 'status-snapshot', '5 0 * * *', async () => {
    const now = new Date()
    const n = await writeSnapshots(db, new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10), now)
    console.info(`[reporting] snapshot written for ${n} checklist(s)`)
  })
  // Scans run here, one at a time per process; each scan runs its own workers in parallel.
  await boss.createQueue(SCAN_QUEUE)
  await boss.work<{ scanId: string }>(SCAN_QUEUE, async (jobs) => {
    for (const job of jobs) await runScanJob(db, job.data.scanId)
  })
  const recover = async () => {
    const resumed = await resumeInterruptedScans(db)
    if (resumed) console.info(`[scan] ${resumed} scan(s) were cut off and have been looked at again`)
  }
  await recover()
  // A scan cut off moments ago still looks alive; the check comes back for it. Safe on every replica.
  await scheduleJob(boss, 'scan-recover', '* * * * *', recover)
  // Where webhooks do not reach ASTRA, new commits are found by asking. Safe on every replica: a head is acted on once.
  await scheduleJob(boss, 'branch-check', '*/15 * * * *', async () => {
    const queued = await checkBranches(db)
    if (queued) console.info(`[scan] the branch check queued ${queued} scan(s)`)
    const settled = await checkFixRequests(db)
    if (settled) console.info(`[fix] ${settled} request(s) had merged or closed`)
  })
  await scheduleJob(boss, 'weekly-scan', '0 6 * * 1', async () => {
    const queued = await weeklyScans(db)
    if (queued) console.info(`[scan] the weekly schedule queued ${queued} scan(s)`)
  })
  // Fix drafts run on their own queue, so a long scan does not hold one up.
  await boss.createQueue(FIX_QUEUE)
  await boss.work<{ fixId: string }>(FIX_QUEUE, async (jobs) => {
    for (const job of jobs) await runFixJob(db, job.data.fixId)
  })
  await scheduleJob(boss, 'fix-recover', '* * * * *', async () => {
    const cut = await failInterruptedFixes(db)
    if (cut) console.info(`[fix] ${cut} fix draft(s) were cut off by a restart`)
  })
  nitro.hooks.hook('close', stopBoss)

  // The LISTEN connection that feeds the live event streams.
  await startBus(process.env.DATABASE_URL)
  nitro.hooks.hook('close', stopBus)
})

import { PgBoss } from 'pg-boss'

let boss: PgBoss | undefined

/** Starts the job queue once per process and returns it. */
export async function startBoss(databaseUrl: string): Promise<PgBoss> {
  if (boss) return boss
  const b = new PgBoss({ connectionString: databaseUrl, schema: 'pgboss' })
  b.on('error', (e) => console.error('[jobs]', e.message))
  await b.start()
  boss = b
  return b
}

export function getBoss(): PgBoss {
  if (!boss) throw new Error('The job queue has not been started.')
  return boss
}

export async function stopBoss(): Promise<void> {
  await boss?.stop()
  boss = undefined
}

/** Registers a queue that runs on a cron schedule (UTC). */
export async function scheduleJob(b: PgBoss, name: string, cron: string, handler: () => Promise<void>): Promise<void> {
  await b.createQueue(name)
  await b.schedule(name, cron)
  await b.work(name, async () => {
    await handler()
  })
}

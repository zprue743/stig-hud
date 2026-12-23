import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import type { Db } from '../db/client'
import { migrationsDir } from './paths'

const LOCK_KEY = 4_157_882_001

/** Applies pending migrations. An advisory lock makes replicas starting together take turns. */
export async function runMigrations(db: Db, folder: string = migrationsDir()): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_KEY})`)
    await migrate(tx as unknown as Db, { migrationsFolder: folder })
  })
}

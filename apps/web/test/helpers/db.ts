import path from 'node:path'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { afterAll, beforeAll, beforeEach } from 'vitest'
import { createDb, type Db } from '../../server/db/client'

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://astra:astra@127.0.0.1:5432/astra_test'

/**
 * Registers hooks that migrate the test database once and empty every table before each test.
 * Returns a getter, because the client only exists after `beforeAll` has run.
 */
export function useTestDb(): () => Db {
  const { db, pool } = createDb(TEST_DATABASE_URL)
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: path.join(import.meta.dirname, '../../server/db/migrations') })
  })
  beforeEach(async () => {
    const rows = await db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public'`)
    const names = rows.rows.map((r) => `"${r.tablename}"`)
    if (names.length) await db.execute(sql.raw(`truncate table ${names.join(', ')} restart identity cascade`))
  })
  afterAll(async () => {
    await pool.end()
  })
  return () => db
}

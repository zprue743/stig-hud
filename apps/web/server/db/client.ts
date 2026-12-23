import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema'

export type Db = NodePgDatabase<typeof schema>

export function createDb(url: string): { db: Db; pool: pg.Pool } {
  const pool = new pg.Pool({ connectionString: url, max: 10 })
  return { db: drizzle(pool, { schema }), pool }
}

let cached: { db: Db; pool: pg.Pool } | undefined

/** The process-wide database client, created from DATABASE_URL on first use. */
export function getDb(): Db {
  if (!cached) {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL is not set.')
    cached = createDb(url)
  }
  return cached.db
}

export function getPool(): pg.Pool {
  getDb()
  return cached!.pool
}

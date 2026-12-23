import { sql } from 'drizzle-orm'
import { definePublic } from '../utils/access'

/** For container and load-balancer checks. Says nothing about the installation. */
export default definePublic(async (_event, db) => {
  await db.execute(sql`select 1`)
  return { ok: true }
})

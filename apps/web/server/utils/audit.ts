import type { Db } from '../db/client'
import { auditLog } from '../db/schema'

/** Writes one line to the audit log. `actor` is a user ID, or `system`. Never put a secret in `detail`. */
export async function audit(db: Db, actor: string, action: string, subject = '', detail: Record<string, unknown> = {}, teamId: string | null = null): Promise<void> {
  await db.insert(auditLog).values({ actor, action, subject, detail, teamId })
}

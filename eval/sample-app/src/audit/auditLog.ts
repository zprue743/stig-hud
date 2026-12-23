import { pool } from '../db/pool.js'

export type AuditOutcome = 'success' | 'failure'

export interface AuditEvent {
  event: string
  username: string | null
  outcome: AuditOutcome
  sourceIp: string | null
  detail?: string
}

// Every audit record gets its timestamp from the database clock (occurred_at defaults to now()).
export async function audit(e: AuditEvent): Promise<void> {
  await pool.query(
    'INSERT INTO audit_log (event, username, outcome, source_ip, detail) VALUES ($1, $2, $3, $4, $5)',
    [e.event, e.username, e.outcome, e.sourceIp, e.detail ?? null],
  )
}

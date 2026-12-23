import { pool } from '../db/pool.js'

const MAX_FAILURES = 3
const WINDOW_MINUTES = 15

export async function isLocked(username: string): Promise<boolean> {
  const { rows } = await pool.query('SELECT locked FROM users WHERE username = $1', [username])
  return rows.length > 0 && rows[0].locked === true
}

// Records a failed sign-in. On the third failure inside the window the account is locked
// and stays locked until an administrator unlocks it.
export async function recordFailure(username: string): Promise<void> {
  await pool.query('INSERT INTO login_failures (username) VALUES ($1)', [username])
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM login_failures
      WHERE username = $1 AND failed_at > now() - ($2 || ' minutes')::interval`,
    [username, String(WINDOW_MINUTES)],
  )
  if (rows[0].n >= MAX_FAILURES) {
    await pool.query('UPDATE users SET locked = TRUE WHERE username = $1', [username])
  }
}

export async function clearFailures(username: string): Promise<void> {
  await pool.query('DELETE FROM login_failures WHERE username = $1', [username])
}

export async function unlock(username: string): Promise<void> {
  await pool.query('UPDATE users SET locked = FALSE WHERE username = $1', [username])
  await clearFailures(username)
}

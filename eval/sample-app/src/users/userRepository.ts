import { pool } from '../db/pool.js'

export interface User {
  id: number
  username: string
  passwordHash: string
  role: 'user' | 'admin'
  locked: boolean
}

export async function findByUsername(username: string): Promise<User | null> {
  const { rows } = await pool.query(
    'SELECT id, username, password_hash AS "passwordHash", role, locked FROM users WHERE username = $1',
    [username],
  )
  return rows[0] ?? null
}

export async function createUser(username: string, passwordHash: string, role: string): Promise<number> {
  const { rows } = await pool.query(
    'INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id',
    [username, passwordHash, role],
  )
  return rows[0].id
}

export async function setPassword(userId: number, passwordHash: string): Promise<void> {
  await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, userId])
}

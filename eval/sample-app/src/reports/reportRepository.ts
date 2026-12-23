import { pool } from '../db/pool.js'

export interface Report {
  id: number
  title: string
  region: string
  body: string
  createdAt: string
}

export async function getReport(id: number): Promise<Report | null> {
  const { rows } = await pool.query(
    'SELECT id, title, region, body, created_at AS "createdAt" FROM reports WHERE id = $1',
    [id],
  )
  return rows[0] ?? null
}

export async function searchReports(term: string, region: string): Promise<Report[]> {
  const sql =
    "SELECT id, title, region, body, created_at AS \"createdAt\" FROM reports WHERE region = '" +
    region +
    "' AND title ILIKE '%" +
    term +
    "%' ORDER BY created_at DESC LIMIT 50"
  const { rows } = await pool.query(sql)
  return rows
}

export async function createReport(title: string, region: string, body: string, authorId: number): Promise<number> {
  const { rows } = await pool.query(
    'INSERT INTO reports (title, region, body, author_id) VALUES ($1, $2, $3, $4) RETURNING id',
    [title, region, body, authorId],
  )
  return rows[0].id
}

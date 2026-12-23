import pg from 'pg'

/**
 * Empties the end-to-end database before the server starts. The server then creates its tables
 * and loads the bundled STIG. Run by `pnpm e2e`, ahead of Playwright.
 */
const target = process.env.E2E_DATABASE_URL ?? 'postgres://astra:astra@127.0.0.1:5432/astra_e2e'
const name = new URL(target).pathname.slice(1)
if (!/e2e|test/.test(name)) throw new Error(`Refusing to empty "${name}": the end-to-end database name must contain "e2e" or "test".`)
const admin = new pg.Client({ connectionString: Object.assign(new URL(target), { pathname: '/postgres' }).toString() })
await admin.connect()
try {
  await admin.query(`drop database if exists "${name}" with (force)`)
  await admin.query(`create database "${name}"`)
} finally {
  await admin.end()
}

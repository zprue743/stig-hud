import { existsSync } from 'node:fs'
import path from 'node:path'

function firstExisting(candidates: string[], what: string): string {
  const found = candidates.find((c) => existsSync(c))
  if (!found) throw new Error(`Could not find ${what}. Looked in: ${candidates.join(', ')}`)
  return found
}

/** The directory holding STIG packs (`packs/asd/...`). Set ASTRA_PACKS_DIR to override. */
export function packsDir(): string {
  const cwd = process.cwd()
  return firstExisting(
    [process.env.ASTRA_PACKS_DIR, path.join(cwd, 'packs'), path.join(cwd, '../../packs'), '/app/packs'].filter((p): p is string => !!p),
    'the packs directory',
  )
}

/** The directory holding SQL migrations. Set ASTRA_MIGRATIONS_DIR to override. */
export function migrationsDir(): string {
  const cwd = process.cwd()
  return firstExisting(
    [
      process.env.ASTRA_MIGRATIONS_DIR,
      path.join(cwd, 'server/db/migrations'),
      path.join(cwd, 'apps/web/server/db/migrations'),
      '/app/migrations',
    ].filter((p): p is string => !!p),
    'the migrations directory',
  )
}

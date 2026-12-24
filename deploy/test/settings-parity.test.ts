import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

/**
 * One table in docs/configuration.md lists every setting. This test keeps it honest: a setting the
 * server reads must be in the table, and the table and .env.example must name the same settings.
 * The Helm chart is held to the same table; the UDS package joins when it exists.
 */
const root = path.join(import.meta.dirname, '../..')
const read = (f: string) => readFileSync(path.join(root, f), 'utf8')

/** Names in the first column of the settings table. */
const documented = () => new Set([...read('docs/configuration.md').matchAll(/^\| `([A-Z][A-Z0-9_]+)` \|/gm)].map((m) => m[1]!))
const inExample = () => new Set([...read('.env.example').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!))

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (name === 'node_modules' || name === 'migrations' || name.startsWith('.')) continue
    if (statSync(full).isDirectory()) sources(full, out)
    else if (/\.(ts|mjs)$/.test(name)) out.push(full)
  }
  return out
}
/** Every environment variable the running server reads. */
function readByServer(): Set<string> {
  const names = new Set<string>()
  const files = [...sources(path.join(root, 'apps/web/server')), ...sources(path.join(root, 'packages/core/src')), ...sources(path.join(root, 'packages/ai/src')), path.join(root, 'apps/web/nuxt.config.ts')]
  for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)) names.add(m[1]!)
  // Set by the runtime, not by the person installing.
  names.delete('NODE_ENV')
  return names
}
// Read only by the development tools, never by the running app.
const DEVELOPMENT_ONLY = new Set(['ASTRA_STIG_KEY'])
// Read by Node itself, not by ASTRA's code.
const RUNTIME_ONLY = new Set(['NODE_EXTRA_CA_CERTS'])
// Read by Docker Compose, not by the app.
const COMPOSE_ONLY = new Set(['ASTRA_PORT', 'ASTRA_DB_PASSWORD'])

test('every setting the server reads is in the settings table', () => {
  const table = documented()
  expect([...readByServer()].filter((n) => !table.has(n)).sort()).toEqual([])
})

test('the settings table lists nothing the server does not read', () => {
  const used = readByServer()
  expect([...documented()].filter((n) => !used.has(n) && !DEVELOPMENT_ONLY.has(n) && !COMPOSE_ONLY.has(n) && !RUNTIME_ONLY.has(n)).sort()).toEqual([])
})

test('.env.example and the settings table name the same settings', () => {
  const table = documented(), example = inExample()
  expect([...table].filter((n) => !example.has(n)).sort()).toEqual([])
  expect([...example].filter((n) => !table.has(n)).sort()).toEqual([])
})

test('Compose reads only settings that are documented', () => {
  const table = documented()
  const used = [...read('docker-compose.yml').matchAll(/\$\{([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]!)
  expect(used.filter((n) => !table.has(n))).toEqual([])
})

/** Settings the chart deliberately does not offer, each for a stated reason. */
const NOT_IN_CHART: Record<string, string> = {
  ASTRA_PACKS_DIR: 'set in the image',
  ASTRA_MIGRATIONS_DIR: 'set in the image',
  ASTRA_SKIP_STARTUP: 'for tools and tests only',
  ASTRA_ALLOW_DEV_SIGN_IN: 'development sign-in is not offered on a cluster',
}

test('the Helm chart can set every setting, and sets none that is not documented', () => {
  const table = documented()
  const deployment = read('deploy/chart/astra/templates/deployment.yaml')
  const set = new Set([...deployment.matchAll(/- name: ([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]!))
  expect([...set].filter((n) => !table.has(n)).sort()).toEqual([])
  const expected = [...table].filter((n) => !DEVELOPMENT_ONLY.has(n) && !COMPOSE_ONLY.has(n) && !(n in NOT_IN_CHART))
  expect(expected.filter((n) => !set.has(n)).sort()).toEqual([])
})

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { routeFiles } from './helpers/app'

/** Routes that work signed out. Keep this list short; each one is a deliberate choice. */
const PUBLIC = new Set([
  'GET /api/health',
  'GET /api/bootstrap',
  'GET /auth/github',
  'GET /auth/oidc',
  'POST /auth/dev',
  // Verified by the code host's signature or secret token instead of a session.
  'POST /webhooks/host/:codeHostId',
])

test('every route declares the action it needs, or is on the public list', () => {
  const unguarded: string[] = []
  const wronglyPublic: string[] = []
  for (const r of routeFiles()) {
    const key = `${r.method.toUpperCase()} ${r.route}`
    const src = readFileSync(r.file, 'utf8')
    const name = path.relative(path.join(import.meta.dirname, '..'), r.file)
    if (PUBLIC.has(key)) {
      if (!/export default (definePublic|defineSignIn)\(/.test(src)) wronglyPublic.push(name)
    } else if (!/export default definePolicy\(\s*'[\w.]+'/.test(src)) unguarded.push(`${key} (${name})`)
  }
  expect(unguarded).toEqual([])
  expect(wronglyPublic).toEqual([])
})

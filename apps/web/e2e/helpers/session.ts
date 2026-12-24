import type { APIRequestContext, Page } from '@playwright/test'
import pg from 'pg'

/** Signs in with the development sign-in. The first person to sign in is the admin. */
export async function signIn(page: Page, login = 'admin'): Promise<{ csrf: string; request: APIRequestContext }> {
  const request = page.context().request
  const r = await request.post('/auth/dev', { data: { login } })
  if (!r.ok()) throw new Error(`Sign-in failed: ${r.status()}`)
  const boot = await (await request.get('/api/bootstrap')).json()
  return { csrf: boot.csrf, request }
}

/** A team to put repositories in, created through the API as the admin. */
export async function ensureTeam(s: { csrf: string; request: APIRequestContext }, name: string): Promise<string> {
  const teams = await (await s.request.get('/api/admin/teams')).json() as { id: string; name: string }[]
  const found = teams.find((t) => t.name === name)
  if (found) return found.id
  const made = await s.request.post('/api/admin/teams', { data: { name }, headers: { 'x-csrf-token': s.csrf } })
  return (await made.json()).id
}

/** A repository with a full checklist on the newest release in the library, made through the API. */
export async function seedChecklist(s: { csrf: string; request: APIRequestContext }, teamName: string, fullPath: string): Promise<{ repositoryId: string; checklistId: string }> {
  const teamId = await ensureTeam(s, teamName)
  const post = async (url: string, data: unknown) => (await s.request.post(url, { data, headers: { 'x-csrf-token': s.csrf } })).json()
  const repos = await (await s.request.get('/api/repositories')).json() as { id: string; fullPath: string }[]
  const repositoryId: string = repos.find((r) => r.fullPath === fullPath)?.id ?? (await post('/api/repositories', { teamId, fullPath })).id
  const lists = await (await s.request.get(`/api/checklists?repositoryId=${repositoryId}`)).json() as { id: string; state: string }[]
  const active = lists.find((c) => c.state === 'active')
  if (active) return { repositoryId, checklistId: active.id }
  const versions = (await (await s.request.get('/api/library')).json()).versions as { id: string }[]
  return { repositoryId, checklistId: (await post('/api/checklists', { repositoryId, versionId: versions[0]!.id })).id }
}

/**
 * A drafted fix, written straight to the end-to-end database: drafting needs a model and a code host,
 * which these tests do not have. Returns the same fix when called again for the repository.
 */
export async function seedFix(repositoryId: string): Promise<string> {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? 'postgres://astra:astra@127.0.0.1:5432/astra_e2e' })
  await db.connect()
  try {
    const found = await db.query<{ id: string }>('select id from fixes where repository_id = $1 limit 1', [repositoryId])
    if (found.rows[0]) return found.rows[0].id
    const before = Array.from({ length: 60 }, (_, i) => `const line${i} = ${i}`).join('\n') + '\n'
    const changes = [{ path: 'src/reports/reportRepository.ts', before, after: before.replace('const line30 = 30', 'const line30 = bound(30)') }, { path: 'test/reports/reportRepository.test.ts', before: null, after: 'it("refuses an unknown sort column", () => {})\n' }]
    const made = await db.query<{ id: string }>(
      `insert into fixes (id, repository_id, group_ids, title, summary, base_sha, changes, state, verify) values (gen_random_uuid(), $1, '{V-222607}', 'Parameterize report queries', 'Both report queries now use bound parameters.', $2, $3, 'verified', $4) returning id`,
      [repositoryId, 'a'.repeat(40), JSON.stringify(changes), JSON.stringify({ fixed: ['V-222607'], worse: [], unconfirmed: [] })],
    )
    return made.rows[0]!.id
  } finally {
    await db.end()
  }
}

/** A share link to a frozen copy of one repository's report, made through the API. */
export async function seedShare(s: { csrf: string; request: APIRequestContext }, repositoryId: string): Promise<string> {
  const made = await s.request.post('/api/reports/share', { data: { repositoryId }, headers: { 'x-csrf-token': s.csrf } })
  if (!made.ok()) throw new Error(`Share failed: ${made.status()}`)
  return (await made.json()).path
}

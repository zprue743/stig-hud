import { eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { codeHostFor, setCodeHostDeps } from '../server/codehost'
import { convertManifest, githubManifest } from '../server/codehost/github'
import { auditLog, codeHosts, repositories } from '../server/db/schema'
import { signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedTeam } from './helpers/seed'

const db = useTestDb()
const TOKEN = 'glpat-PLAINTOKEN-77aa'
afterEach(() => setCodeHostDeps({}))

/** A GitLab instance with two projects; `archive` false makes the archive call fail. */
function fakeGitLab(opts: { archive?: boolean; expires?: string | null } = {}) {
  const calls: string[] = []
  setCodeHostDeps({
    fetchImpl: (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input)
      calls.push(url)
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
      if (url.endsWith('/version')) return json({ version: '19.4.1' })
      if (url.endsWith('/personal_access_tokens/self')) return json({ expires_at: opts.expires ?? null })
      if (url.includes('/projects?')) {
        const all = [{ id: 314, path_with_namespace: 'platform/payments/api', default_branch: 'trunk', visibility: 'private' }, { id: 315, path_with_namespace: 'platform/site', default_branch: 'main', visibility: 'internal' }]
        const q = new URL(url).searchParams.get('search')
        return json(q ? all.filter((p) => p.path_with_namespace.includes(q)) : all)
      }
      if (url.includes('/repository/commits/')) return json({ id: 'abc123' })
      if (url.includes('/archive.tar.gz')) return opts.archive === false ? json({ message: '403 Forbidden' }, 403) : new Response(new Uint8Array([1]))
      return json({ message: '404 Not Found' }, 404)
    }) as typeof fetch,
  })
  return calls
}
const gitlab = { kind: 'gitlab', name: 'Lab GitLab', baseUrl: 'https://gitlab.example/', token: TOKEN }

test('a connection is tested before it is saved, and its token is sealed and never returned', async () => {
  const admin = await signInAs(db(), { admin: true })
  fakeGitLab({ expires: '2027-06-01' })
  const made = await admin.send('POST', '/api/admin/code-hosts', gitlab)
  expect(made.status).toBe(200)
  expect(made.body).toMatchObject({ kind: 'gitlab', name: 'Lab GitLab', baseUrl: 'https://gitlab.example', hasCredentials: true, capabilities: { version: '19.4.1', read: true } })
  expect(made.body.tokenExpiresAt).toMatch(/^2027-06-01/)
  const [row] = await db().select().from(codeHosts)
  expect(row!.credentialsCiphertext).toBeTruthy()
  expect(row!.credentialsCiphertext).not.toContain('PLAINTOKEN')
  const list = await admin.get('/api/admin/code-hosts')
  expect(list.body.hosts).toHaveLength(1)
  expect(list.text).not.toContain('PLAINTOKEN')
  expect(list.text).not.toContain(row!.credentialsCiphertext!)
  expect(JSON.stringify(await db().select().from(auditLog))).not.toContain('PLAINTOKEN')
  expect((await codeHostFor(db(), row!.id)).kind).toBe('gitlab')
})

test('a connection that cannot read code is not saved', async () => {
  const admin = await signInAs(db(), { admin: true })
  fakeGitLab({ archive: false })
  const r = await admin.send('POST', '/api/admin/code-hosts', gitlab)
  expect(r.status).toBe(422)
  expect(JSON.stringify(r.body)).toMatch(/read_repository/)
  expect(await db().select().from(codeHosts)).toHaveLength(0)
})

test('a repository link pasted as a GitHub address still connects to the server itself', async () => {
  const admin = await signInAs(db(), { admin: true })
  const calls: string[] = []
  setCodeHostDeps({
    fetchImpl: (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input)
      calls.push(url)
      if (url.startsWith('https://api.github.com/user/repos')) return new Response(JSON.stringify([{ id: 1, full_name: 'acme/site', default_branch: 'main', private: true, permissions: { push: false } }]))
      // What github.com answers for a web page that does not exist: no JSON.
      return new Response('<html>Not Found</html>', { status: 404 })
    }) as typeof fetch,
  })
  const made = await admin.send('POST', '/api/admin/code-hosts', { kind: 'github', name: 'site', baseUrl: 'https://github.com/acme/site', token: 'github_pat_x' })
  expect(made.status).toBe(200)
  expect(made.body.baseUrl).toBe('https://github.com')
  expect(calls.every((u) => u.startsWith('https://api.github.com/'))).toBe(true)
  // A GitLab address keeps its path: a self-managed GitLab can live under one.
  expect((await import('../server/repos/codehosts')).cleanBaseUrl('https://code.example/gitlab/', 'gitlab')).toBe('https://code.example/gitlab')
})

test('when GitHub cannot find the API at the address given, the message says what the address should be', async () => {
  const admin = await signInAs(db(), { admin: true })
  setCodeHostDeps({ fetchImpl: (async () => new Response('<html>Not Found</html>', { status: 404 })) as typeof fetch })
  const r = await admin.send('POST', '/api/admin/code-hosts', { kind: 'github', name: 'site', baseUrl: 'https://ghe.example', token: 'ghp_x' })
  expect(r.status).toBe(422)
  expect(r.text).toMatch(/Address/)
  expect(r.text).toMatch(/https:\/\/ghe\.example\/api\/v3/)
  expect(await db().select().from(codeHosts)).toHaveLength(0)
})

test('only an admin manages connections', async () => {
  const teamId = await seedTeam(db())
  const lead = await signInAs(db(), { teams: { [teamId]: 'lead' } })
  fakeGitLab()
  expect((await lead.get('/api/admin/code-hosts')).status).toBe(403)
  expect((await lead.send('POST', '/api/admin/code-hosts', gitlab)).status).toBe(403)
})

test('a bad address or kind is refused', async () => {
  const admin = await signInAs(db(), { admin: true })
  fakeGitLab()
  expect((await admin.send('POST', '/api/admin/code-hosts', { ...gitlab, baseUrl: 'gitlab.example' })).status).toBe(400)
  expect((await admin.send('POST', '/api/admin/code-hosts', { ...gitlab, kind: 'bitbucket' })).status).toBe(400)
  expect((await admin.send('POST', '/api/admin/code-hosts', { ...gitlab, token: '' })).status).toBe(400)
})

test('a connection lists what it can reach, and a repository is connected through it', async () => {
  const admin = await signInAs(db(), { admin: true })
  const teamId = await seedTeam(db())
  fakeGitLab()
  const host = (await admin.send('POST', '/api/admin/code-hosts', gitlab)).body
  const reach = await admin.get(`/api/admin/code-hosts/${host.id}/repositories?q=payments`)
  expect(reach.body.repositories).toEqual([{ externalId: '314', fullPath: 'platform/payments/api', defaultBranch: 'trunk', private: true, connected: false }])
  expect(reach.body.truncated).toBe(false)

  const added = await admin.send('POST', '/api/repositories', { teamId, fullPath: 'platform/payments/api', codeHostId: host.id })
  expect(added.status).toBe(200)
  const [repo] = await db().select().from(repositories).where(eq(repositories.id, added.body.id))
  expect(repo).toMatchObject({ codeHostId: host.id, externalId: '314', fullPath: 'platform/payments/api', defaultBranch: 'trunk', teamId })
  expect((await admin.get(`/api/admin/code-hosts/${host.id}/repositories`)).body.repositories.find((r: { externalId: string }) => r.externalId === '314').connected).toBe(true)

  // The list of connections names what each one has connected, and which team owns it.
  const listed = (await admin.get('/api/admin/code-hosts')).body.hosts.find((h: { id: string }) => h.id === host.id)
  expect(listed.repositoryCount).toBe(1)
  expect(listed.repositories).toEqual([{ id: added.body.id, fullPath: 'platform/payments/api', team: expect.any(String) }])

  expect((await admin.send('POST', '/api/repositories', { teamId, fullPath: 'platform/unknown', codeHostId: host.id })).status).toBe(404)
  expect((await admin.send('POST', '/api/repositories', { teamId, fullPath: 'platform/payments/api', codeHostId: host.id })).status).toBe(409)

  // A connection with repositories behind it cannot be removed.
  expect((await admin.send('DELETE', `/api/admin/code-hosts/${host.id}`)).status).toBe(409)
})

test('a team lead cannot connect a repository on a code host', async () => {
  const admin = await signInAs(db(), { admin: true })
  const teamId = await seedTeam(db())
  const lead = await signInAs(db(), { teams: { [teamId]: 'lead' } })
  fakeGitLab()
  const host = (await admin.send('POST', '/api/admin/code-hosts', gitlab)).body
  const r = await lead.send('POST', '/api/repositories', { teamId, fullPath: 'platform/payments/api', codeHostId: host.id })
  expect(r.status).toBe(403)
  expect((await lead.send('POST', '/api/repositories', { teamId, fullPath: 'by-hand/app' })).status).toBe(200)
})

test('a token is replaced without touching connected repositories, and a test stores what it finds', async () => {
  const admin = await signInAs(db(), { admin: true })
  const teamId = await seedTeam(db())
  fakeGitLab({ expires: '2027-01-02' })
  const host = (await admin.send('POST', '/api/admin/code-hosts', gitlab)).body
  await admin.send('POST', '/api/repositories', { teamId, fullPath: 'platform/site', codeHostId: host.id })

  fakeGitLab({ expires: '2028-01-02' })
  const replaced = await admin.send('PUT', `/api/admin/code-hosts/${host.id}`, { token: 'glpat-NEWTOKEN-1234', name: 'Lab' })
  expect(replaced.status).toBe(200)
  expect(replaced.body).toMatchObject({ name: 'Lab' })
  expect(replaced.body.tokenExpiresAt).toMatch(/^2028-01-02/)
  expect(await db().select().from(repositories)).toHaveLength(1)

  fakeGitLab({ archive: false })
  expect((await admin.send('PUT', `/api/admin/code-hosts/${host.id}`, { token: 'glpat-BAD' })).status).toBe(422)
  const tested = await admin.send('POST', `/api/admin/code-hosts/${host.id}/test`, {})
  expect(tested.body.capabilities.read).toBe(false)
  const actions = (await db().select().from(auditLog)).map((l) => l.action)
  expect(actions).toEqual(expect.arrayContaining(['code_host.added', 'code_host.credentials_changed', 'code_host.tested']))
})

test('the list says when a token is about to expire', async () => {
  const admin = await signInAs(db(), { admin: true })
  const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)
  fakeGitLab({ expires: soon })
  await admin.send('POST', '/api/admin/code-hosts', gitlab)
  expect((await admin.get('/api/admin/code-hosts')).body.hosts[0]).toMatchObject({ expiresSoon: true })
})

test('the GitHub App manifest asks for the permissions and events ASTRA uses', () => {
  const m = githubManifest({ name: 'ASTRA', appUrl: 'https://astra.example', state: 's' })
  // Read-only by default. Reading pull requests is what the pull request event needs.
  expect(m.default_permissions).toEqual({ contents: 'read', pull_requests: 'read', metadata: 'read' })
  expect(m.hook_attributes).toEqual({ url: `${m.url}/webhooks/host/github-app`, active: true })
  expect(m.default_events).toEqual(['push', 'pull_request'])
  expect(m.redirect_url).toBe('https://astra.example/api/admin/code-hosts/github-callback')
  expect(m.public).toBe(false)
})

test('a manifest code is exchanged on the connection\'s own host', async () => {
  const calls: string[] = []
  const impl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    calls.push(`${init?.method} ${String(input)}`)
    return new Response(JSON.stringify({ id: 99, slug: 'astra', pem: 'PEM', webhook_secret: 'whs', client_id: 'cid', client_secret: 'cs', html_url: 'https://ghe.example/apps/astra' }), { status: 201 })
  }) as typeof fetch
  const app = await convertManifest('https://ghe.example', 'code123', impl)
  expect(calls).toEqual(['POST https://ghe.example/api/v3/app-manifests/code123/conversions'])
  expect(app).toEqual({ appId: '99', privateKey: 'PEM', webhookSecret: 'whs', clientId: 'cid', clientSecret: 'cs', installUrl: 'https://ghe.example/apps/astra/installations/new' })
})

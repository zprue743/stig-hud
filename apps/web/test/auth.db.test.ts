import { desc, eq } from 'drizzle-orm'
import { afterEach, expect, test, vi } from 'vitest'
import { auditLog, invitations, users } from '../server/db/schema'
import { updateSettings } from '../server/repos/settings'
import { signIn } from '../server/utils/auth'
import { ForbiddenError } from '../server/utils/errors'
import { anonymous, clientFor, sessionFor, signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedTeam } from './helpers/seed'

const db = useTestDb()
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
const who = (login: string) => ({ subject: `github:${login}`, login, name: login })

test('a request with no session gets 401', async () => {
  expect((await anonymous.get('/api/library')).status).toBe(401)
  expect((await anonymous.get('/api/settings')).status).toBe(401)
})

test('the page bootstrap works signed out and says so', async () => {
  const r = await anonymous.get('/api/bootstrap')
  expect(r.status).toBe(200)
  expect(r.body).toMatchObject({ user: null, authMode: 'github', marking: { text: 'UNCLASSIFIED' } })
})

test('a person who is not an admin cannot change settings', async () => {
  const teamId = await seedTeam(db())
  const lead = await signInAs(db(), { teams: { [teamId]: 'lead' } })
  expect((await lead.send('PUT', '/api/settings', { sessionIdleMinutes: 30 })).status).toBe(403)
  const admin = await signInAs(db(), { admin: true })
  const r = await admin.send('PUT', '/api/settings', { sessionIdleMinutes: 30 })
  expect(r.status).toBe(200)
  expect(r.body.sessionIdleMinutes).toBe(30)
})

test('a state-changing request without the CSRF header is refused', async () => {
  const admin = await signInAs(db(), { admin: true })
  expect((await admin.sendWithoutCsrf('PUT', '/api/settings', { sessionIdleMinutes: 30 })).status).toBe(403)
  expect((await admin.send('PUT', '/api/settings', { sessionIdleMinutes: 30 }, { 'x-csrf-token': 'wrong' })).status).toBe(403)
})

test('a session idle for longer than the limit is ended', async () => {
  const teamId = await seedTeam(db())
  const stale = await signInAs(db(), { teams: { [teamId]: 'viewer' }, seenAt: Date.now() - 16 * 60_000 })
  expect((await stale.get('/api/library')).status).toBe(401)
  const fresh = await signInAs(db(), { teams: { [teamId]: 'viewer' }, seenAt: Date.now() - 14 * 60_000 })
  expect((await fresh.get('/api/library')).status).toBe(200)
  await updateSettings(db(), { sessionIdleMinutes: 5 })
  const shorter = await signInAs(db(), { teams: { [teamId]: 'viewer' }, seenAt: Date.now() - 6 * 60_000 })
  expect((await shorter.get('/api/library')).status).toBe(401)
})

test('a deactivated person is signed out at their next request', async () => {
  const admin = await signInAs(db(), { admin: true })
  expect((await admin.get('/api/library')).status).toBe(200)
  await db().update(users).set({ active: false }).where(eq(users.id, admin.userId))
  expect((await admin.get('/api/library')).status).toBe(401)
})

test('the first person to sign in becomes the admin, and sign-in is written to the audit log', async () => {
  const id = await signIn(db(), who('first'), 'github')
  const [u] = await db().select().from(users).where(eq(users.id, id))
  expect(u).toMatchObject({ login: 'first', isAdmin: true, active: true })
  const log = await db().select().from(auditLog).orderBy(desc(auditLog.at), desc(auditLog.id))
  expect(log.map((l) => l.action).sort()).toEqual(['admin.first', 'sign_in'])
  expect(log.every((l) => l.actor === id)).toBe(true)
})

test('once an admin exists, a login with no grant and no invitation is refused', async () => {
  await signIn(db(), who('first'), 'github')
  await expect(signIn(db(), who('stranger'), 'github')).rejects.toBeInstanceOf(ForbiddenError)
  expect(await db().select().from(users).where(eq(users.login, 'stranger'))).toHaveLength(0)
  const refused = await db().select().from(auditLog).where(eq(auditLog.action, 'sign_in.refused'))
  expect(refused).toHaveLength(1)
})

test('an invitation lets a login in with the invited role, whatever the letter case', async () => {
  const admin = await signIn(db(), who('first'), 'github')
  const teamId = await seedTeam(db())
  await db().insert(invitations).values({ login: 'New-Dev', teamId, role: 'reviewer', invitedBy: admin })
  const id = await signIn(db(), who('new-dev'), 'github')
  const c = clientFor(id, await sessionFor(id))
  const boot = await c.get('/api/bootstrap')
  expect(boot.body.user).toMatchObject({ login: 'new-dev', isAdmin: false })
  expect(boot.body.teams).toEqual([{ id: teamId, name: expect.any(String), role: 'reviewer' }])
  expect(typeof boot.body.csrf).toBe('string')
  await expect(signIn(db(), who('new-dev'), 'github')).resolves.toBe(id)
})

test('GitHub sign-in: the callback exchanges the code, signs the person in and sets a session cookie', async () => {
  vi.stubEnv('GITHUB_APP_CLIENT_ID', 'cid')
  vi.stubEnv('GITHUB_APP_CLIENT_SECRET', 'csecret')
  const start = await anonymous.get('/auth/github')
  expect(start.status).toBe(302)
  const to = new URL(start.headers.get('location')!)
  expect(`${to.origin}${to.pathname}`).toBe('https://github.com/login/oauth/authorize')
  expect(to.searchParams.get('client_id')).toBe('cid')
  const state = to.searchParams.get('state')!
  const cookie = start.headers.getSetCookie().map((c) => c.split(';')[0]).at(-1)!

  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
    const u = String(url)
    if (u === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'tok' })
    if (u === 'https://api.github.com/user') return Response.json({ id: 42, login: 'octo', name: 'Octo Cat', email: null })
    throw new Error(`unexpected fetch ${u}`)
  }))
  const wrong = await anonymous.get('/auth/github?code=abc&state=nope', { cookie })
  expect(wrong.headers.get('location')).toBe('/login?error=expired')
  // Pressing Cancel on GitHub must not start the sign-in again: that would go round in circles.
  expect((await anonymous.get('/auth/github?error=access_denied&state=nope', { cookie })).headers.get('location')).toBe('/login?error=cancelled')
  const back = await anonymous.get(`/auth/github?code=abc&state=${state}`, { cookie })
  expect(back.status).toBe(302)
  expect(back.headers.get('location')).toBe('/')
  const session = back.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')).at(-1)!
  expect(back.headers.getSetCookie().join(';')).toMatch(/HttpOnly/i)
  const boot = await anonymous.get('/api/bootstrap', { cookie: session })
  expect(boot.body.user).toMatchObject({ login: 'octo', name: 'Octo Cat', isAdmin: true })
})

test('the sign-in routes of the other modes answer 404', async () => {
  expect((await anonymous.get('/auth/oidc')).status).toBe(404)
  expect((await anonymous.send('POST', '/auth/dev', { login: 'x' })).status).toBe(404)
  vi.stubEnv('ASTRA_AUTH_MODE', 'dev')
  expect((await anonymous.get('/auth/github')).status).toBe(404)
  const dev = await anonymous.send('POST', '/auth/dev', { login: 'local-admin' })
  expect(dev.status).toBe(200)
})

test('signing out clears the session', async () => {
  const admin = await signInAs(db(), { admin: true })
  const out = await admin.send('POST', '/auth/logout')
  expect(out.status).toBe(200)
  const cleared = out.headers.getSetCookie().map((c) => c.split(';')[0]).at(-1)!
  expect((await anonymous.get('/api/library', { cookie: cleared })).status).toBe(401)
})

test('the audit log is for admins and can be filtered', async () => {
  const teamId = await seedTeam(db())
  const admin = await signInAs(db(), { admin: true })
  await admin.send('PUT', '/api/settings', { sessionIdleMinutes: 20 })
  const lead = await signInAs(db(), { teams: { [teamId]: 'lead' } })
  expect((await lead.get('/api/audit')).status).toBe(403)
  const r = await admin.get('/api/audit?action=settings.updated')
  expect(r.status).toBe(200)
  expect(r.body.rows).toHaveLength(1)
  expect(r.body.rows[0]).toMatchObject({ action: 'settings.updated', actor: admin.userId, actorName: expect.any(String) })
  expect(r.body.total).toBe(1)
})

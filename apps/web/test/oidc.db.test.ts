import { eq } from 'drizzle-orm'
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { accessGrants, auditLog, groupMappings, users } from '../server/db/schema'
import { configProblems } from '../server/utils/config'
import { anonymous } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedTeam } from './helpers/seed'

const db = useTestDb()
const ISSUER = 'https://sso.example.test/realms/astra'
let privateKey: CryptoKey
let jwk: JWK
let otherKey: CryptoKey

beforeAll(async () => {
  const pair = await generateKeyPair('RS256')
  privateKey = pair.privateKey
  jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
  otherKey = (await generateKeyPair('RS256')).privateKey
})
beforeEach(() => {
  vi.stubEnv('ASTRA_AUTH_MODE', 'oidc')
  vi.stubEnv('ASTRA_OIDC_ISSUER', ISSUER)
  vi.stubEnv('ASTRA_OIDC_CLIENT_ID', 'astra')
  vi.stubEnv('ASTRA_OIDC_CLIENT_SECRET', 'shh')
  vi.stubEnv('ASTRA_OIDC_ADMIN_GROUP', '/ASTRA/Admins')
})
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

interface TokenOpts { groups?: string[]; aud?: string; iss?: string; exp?: string; key?: CryptoKey; nonce?: string; sub?: string }
async function idToken(nonce: string, o: TokenOpts = {}) {
  return new SignJWT({ nonce: o.nonce ?? nonce, groups: o.groups ?? [], preferred_username: 'dana', name: 'Dana R', email: 'dana@example.test' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject(o.sub ?? 'abc-123').setIssuer(o.iss ?? ISSUER).setAudience(o.aud ?? 'astra')
    .setIssuedAt().setExpirationTime(o.exp ?? '5m').sign(o.key ?? privateKey)
}

/** Runs the whole redirect and callback, with the identity provider played by a stubbed fetch. */
async function signInWith(o: TokenOpts = {}) {
  const posted: URLSearchParams[] = []
  let nonce = ''
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url)
    if (u === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/certs` })
    }
    if (u === `${ISSUER}/certs`) return Response.json({ keys: [jwk] })
    if (u === `${ISSUER}/token`) {
      posted.push(new URLSearchParams(String(init?.body)))
      return Response.json({ id_token: await idToken(nonce, o), access_token: 'x', token_type: 'Bearer' })
    }
    throw new Error(`unexpected fetch ${u}`)
  }))
  const start = await anonymous.get('/auth/oidc')
  expect(start.status).toBe(302)
  const to = new URL(start.headers.get('location')!)
  nonce = to.searchParams.get('nonce')!
  const cookie = start.headers.getSetCookie().map((c) => c.split(';')[0]).at(-1)!
  const back = await anonymous.get(`/auth/oidc?code=abc&state=${to.searchParams.get('state')}`, { cookie })
  const session = back.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')).at(-1)
  return { to, back, session, posted }
}

test('the redirect uses the authorization code flow with PKCE, and the callback sends the verifier', async () => {
  const { to, posted, back } = await signInWith({ groups: ['/ASTRA/Admins'] })
  expect(`${to.origin}${to.pathname}`).toBe(`${ISSUER}/auth`)
  expect(Object.fromEntries(to.searchParams)).toMatchObject({ response_type: 'code', client_id: 'astra', code_challenge_method: 'S256', redirect_uri: 'http://localhost:3000/auth/oidc' })
  expect(to.searchParams.get('scope')).toContain('openid')
  expect(to.searchParams.get('code_challenge')).toBeTruthy()
  expect(posted[0]!.get('code_verifier')).toBeTruthy()
  expect(posted[0]!.get('grant_type')).toBe('authorization_code')
  expect(back.status).toBe(302)
})

test('a valid token signs the person in with the grants their groups map to', async () => {
  const pay = await seedTeam(db(), 'Payments')
  await db().insert(groupMappings).values([
    { groupPath: '/ASTRA/Payments/Developers', teamId: pay, role: 'reviewer' },
    { groupPath: '/ASTRA/Leadership', teamId: null, role: 'report_reader' },
  ])
  const { session } = await signInWith({ groups: ['/ASTRA/Payments/Developers', '/ASTRA/Leadership', '/Unrelated'] })
  const boot = await anonymous.get('/api/bootstrap', { cookie: session! })
  expect(boot.body.user).toMatchObject({ login: 'dana', name: 'Dana R', isAdmin: false })
  expect(boot.body.teams).toEqual([{ id: pay, name: 'Payments', role: 'reviewer' }])
  const [u] = await db().select().from(users)
  expect(u!.subject).toBe('oidc:abc-123')
  const grants = await db().select().from(accessGrants).where(eq(accessGrants.userId, u!.id))
  expect(grants.map((g) => [g.teamId, g.role, g.source]).sort()).toEqual([[null, 'report_reader', 'group'], [pay, 'reviewer', 'group']].sort())
  expect(await db().select().from(auditLog).where(eq(auditLog.action, 'sign_in'))).toHaveLength(1)
})

test('grants follow the groups at every sign-in, and grants made by hand are left alone', async () => {
  const pay = await seedTeam(db(), 'Payments')
  const other = await seedTeam(db(), 'Other')
  await db().insert(groupMappings).values({ groupPath: '/Devs', teamId: pay, role: 'reviewer' })
  await signInWith({ groups: ['/Devs'] })
  const [u] = await db().select().from(users)
  await db().insert(accessGrants).values({ userId: u!.id, teamId: other, role: 'viewer', source: 'manual' })
  const again = await signInWith({ groups: [] })
  expect(again.back.status).toBe(302)
  const grants = await db().select().from(accessGrants).where(eq(accessGrants.userId, u!.id))
  expect(grants.map((g) => [g.teamId, g.source])).toEqual([[other, 'manual']])
})

test('the admin group makes an admin, and leaving it removes that', async () => {
  await signInWith({ groups: ['/ASTRA/Admins'] })
  expect((await db().select().from(users))[0]!.isAdmin).toBe(true)
  const t = await seedTeam(db(), 'T')
  await db().insert(groupMappings).values({ groupPath: '/Devs', teamId: t, role: 'viewer' })
  await signInWith({ groups: ['/Devs', '/ASTRA/Admins-test'] })
  expect((await db().select().from(users))[0]!.isAdmin).toBe(false)
})

test.each([
  ['a person in no mapped group', { groups: ['/Nobody'] }, 'no_mapped_group'],
  ['a token for another audience', { groups: ['/ASTRA/Admins'], aud: 'someone-else' }, 'unverified'],
  ['a token from another issuer', { groups: ['/ASTRA/Admins'], iss: 'https://evil.example.test' }, 'unverified'],
  ['an expired token', { groups: ['/ASTRA/Admins'], exp: '-1m' }, 'unverified'],
  ['a token signed with another key', { groups: ['/ASTRA/Admins'], key: undefined as unknown as CryptoKey, sub: 'forged' }, 'unverified'],
  ['a token with the wrong nonce', { groups: ['/ASTRA/Admins'], nonce: 'replayed' }, 'unverified'],
] as const)('%s is refused and gets no session', async (name, opts, reason) => {
  const o: TokenOpts = { ...opts }
  if (name.includes('another key')) o.key = otherKey
  const { back, session } = await signInWith(o)
  expect(back.headers.get('location')).toBe(`/login?error=${reason}`)
  // A cookie may come back (the pending sign-in was cleared), but it signs nobody in.
  const boot = await anonymous.get('/api/bootstrap', session ? { cookie: session } : undefined)
  expect(boot.body.user).toBeNull()
})

test('losing every mapped group ends the access an open session still has', async () => {
  const t = await seedTeam(db(), 'T')
  await db().insert(groupMappings).values({ groupPath: '/Devs', teamId: t, role: 'viewer' })
  const { session } = await signInWith({ groups: ['/Devs', '/ASTRA/Admins'] })
  expect((await anonymous.get('/api/bootstrap', { cookie: session! })).body.user).toMatchObject({ isAdmin: true })
  await signInWith({ groups: ['/Elsewhere'] })
  const boot = (await anonymous.get('/api/bootstrap', { cookie: session! })).body
  expect(boot.user.isAdmin).toBe(false)
  expect(boot.teams).toEqual([])
})

test('an identity provider that refuses or does not answer sends the person back with a reason', async () => {
  const asked = vi.fn(async () => { throw new TypeError('fetch failed') })
  vi.stubGlobal('fetch', asked)
  expect((await anonymous.get('/auth/oidc?error=access_denied')).headers.get('location')).toBe('/login?error=cancelled')
  expect((await anonymous.get('/auth/oidc?error=invalid_scope')).headers.get('location')).toBe('/login?error=rejected')
  expect(asked).not.toHaveBeenCalled()
  expect((await anonymous.get('/auth/oidc')).headers.get('location')).toBe('/login?error=unreachable')
})

test('a callback with the wrong state is refused', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/certs` })))
  const start = await anonymous.get('/auth/oidc')
  const cookie = start.headers.getSetCookie().map((c) => c.split(';')[0]).at(-1)!
  expect((await anonymous.get('/auth/oidc?code=abc&state=wrong', { cookie })).headers.get('location')).toBe('/login?error=expired')
})

test('each mode answers 404 on the other mode\'s sign-in route', async () => {
  expect((await anonymous.get('/auth/github')).status).toBe(404)
  vi.stubEnv('ASTRA_AUTH_MODE', 'github')
  expect((await anonymous.get('/auth/oidc')).status).toBe(404)
})

test('start-up problems are named: missing issuer, and nobody who could be an admin', () => {
  const base = { ASTRA_SECRET: 'x'.repeat(32), ASTRA_AUTH_MODE: 'oidc' }
  expect(configProblems({ ...base })).toEqual([expect.stringContaining('ASTRA_OIDC_ISSUER')])
  const withIssuer = { ...base, ASTRA_OIDC_ISSUER: ISSUER, ASTRA_OIDC_CLIENT_ID: 'astra' }
  expect(configProblems(withIssuer)).toEqual([expect.stringContaining('ASTRA_OIDC_ADMIN_GROUP')])
  expect(configProblems(withIssuer, true)).toEqual([])
  expect(configProblems({ ...withIssuer, ASTRA_OIDC_ADMIN_GROUP: '/A' })).toEqual([])
  expect(configProblems({ ASTRA_SECRET: 'short' })).toEqual([expect.stringContaining('ASTRA_SECRET')])
  expect(configProblems({ ASTRA_SECRET: 'x'.repeat(32), ASTRA_AUTH_MODE: 'dev', NODE_ENV: 'production' })).toHaveLength(1)
})

test('an identity provider whose issuer ends in a slash can sign people in', async () => {
  await signInWith({ groups: ['/ASTRA/Admins'], iss: `${ISSUER}/`, sub: 'slash-issuer' })
  expect((await db().select().from(users)).map((u) => u.subject).join(' ')).toContain('slash-issuer')
})

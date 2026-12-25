import { createHash, randomBytes } from 'node:crypto'
import { createError, getQuery, sendRedirect } from 'h3'
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose'
import { signIn } from '../../utils/auth'
import { authMode, baseUrl, oidcSignIn } from '../../utils/config'
import { appSession, startSession } from '../../utils/session'
import { askProvider, checkCallback, defineSignIn, SignInFailedError } from '../../utils/sign-in'

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }

async function discover(issuer: string): Promise<Discovery> {
  const res = await askProvider(`${issuer}/.well-known/openid-configuration`, { headers: { accept: 'application/json' } })
  const d = (await res.json().catch(() => null)) as Discovery | null
  if (!res.ok || !d?.authorization_endpoint || !d.token_endpoint || !d.jwks_uri) {
    throw new SignInFailedError('unreachable', `${issuer} did not return its OpenID configuration (${res.status}). Check ASTRA_OIDC_ISSUER.`)
  }
  return d
}
const rand = () => randomBytes(32).toString('base64url')

/**
 * Sign-in with any OpenID Connect provider: authorization code flow with PKCE. The ID token's
 * signature, issuer, audience, expiry and nonce are checked before anything in it is believed.
 */
export default defineSignIn(async (event, db) => {
  if (authMode() !== 'oidc') throw createError({ statusCode: 404 })
  const cfg = oidcSignIn()
  if (!cfg) throw createError({ statusCode: 503, statusMessage: 'OIDC sign-in is not set up. Set ASTRA_OIDC_ISSUER and ASTRA_OIDC_CLIENT_ID.' })
  const q = getQuery(event)
  checkCallback(q)
  const session = await appSession(event)
  const redirectUri = `${baseUrl()}/auth/oidc`
  const d = await discover(cfg.issuer)

  if (typeof q.code !== 'string') {
    const oauth = { state: rand(), nonce: rand(), verifier: rand() }
    await session.update({ oauth })
    const to = new URL(d.authorization_endpoint)
    for (const [k, v] of Object.entries({
      response_type: 'code', client_id: cfg.clientId, redirect_uri: redirectUri, scope: 'openid profile email',
      state: oauth.state, nonce: oauth.nonce, code_challenge: createHash('sha256').update(oauth.verifier).digest('base64url'), code_challenge_method: 'S256',
    })) to.searchParams.set(k, v)
    return sendRedirect(event, to.toString())
  }

  const pending = session.data.oauth
  if (!pending?.verifier || !pending.nonce || q.state !== pending.state) {
    throw new SignInFailedError('expired')
  }
  await session.update({ oauth: undefined })
  const form = new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri, client_id: cfg.clientId, code_verifier: pending.verifier })
  if (cfg.clientSecret) form.set('client_secret', cfg.clientSecret)
  const tokenRes = await askProvider(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() })
  const tokens = (await tokenRes.json().catch(() => ({}))) as { id_token?: string }
  if (!tokenRes.ok || !tokens.id_token) throw new SignInFailedError('rejected', `the token endpoint answered ${tokenRes.status}`)

  const jwksRes = await askProvider(d.jwks_uri, { headers: { accept: 'application/json' } })
  const jwks = (await jwksRes.json().catch(() => null)) as JSONWebKeySet | null
  if (!jwksRes.ok || !jwks?.keys) throw new SignInFailedError('unreachable', `the signing keys could not be read (${jwksRes.status})`)
  let claims: Record<string, unknown>
  try {
    claims = (await jwtVerify(tokens.id_token, createLocalJWKSet(jwks), { issuer: [cfg.issuer, `${cfg.issuer}/`], audience: cfg.clientId })).payload
  } catch (e) {
    throw new SignInFailedError('unverified', e instanceof Error ? e.message : String(e))
  }
  if (claims.nonce !== pending.nonce || typeof claims.sub !== 'string' || !claims.sub) throw new SignInFailedError('unverified', 'the nonce or subject does not match')

  const raw = claims[cfg.groupsClaim]
  const groups = Array.isArray(raw) ? raw.filter((g): g is string => typeof g === 'string') : []
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const userId = await signIn(db, {
    subject: `oidc:${claims.sub}`,
    login: text(claims.preferred_username) || text(claims.email) || claims.sub,
    name: text(claims.name) || text(claims.preferred_username),
    email: text(claims.email),
    groups,
  }, 'oidc')
  await startSession(event, userId)
  return sendRedirect(event, '/')
})

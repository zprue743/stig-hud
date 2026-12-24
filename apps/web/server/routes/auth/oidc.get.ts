import { createHash, randomBytes } from 'node:crypto'
import { createError, getQuery, sendRedirect } from 'h3'
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose'
import { definePublic } from '../../utils/access'
import { signIn } from '../../utils/auth'
import { authMode, baseUrl, oidcSignIn } from '../../utils/config'
import { ForbiddenError } from '../../utils/errors'
import { appSession, startSession } from '../../utils/session'

interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string }

async function discover(issuer: string): Promise<Discovery> {
  const res = await fetch(`${issuer}/.well-known/openid-configuration`, { headers: { accept: 'application/json' } })
  const d = (await res.json().catch(() => null)) as Discovery | null
  if (!res.ok || !d?.authorization_endpoint || !d.token_endpoint || !d.jwks_uri) {
    throw createError({ statusCode: 502, statusMessage: 'The identity provider could not be reached. Check ASTRA_OIDC_ISSUER.' })
  }
  return d
}
const rand = () => randomBytes(32).toString('base64url')

/**
 * Sign-in with any OpenID Connect provider: authorization code flow with PKCE. The ID token's
 * signature, issuer, audience, expiry and nonce are checked before anything in it is believed.
 */
export default definePublic(async (event, db) => {
  if (authMode() !== 'oidc') throw createError({ statusCode: 404 })
  const cfg = oidcSignIn()
  if (!cfg) throw createError({ statusCode: 503, statusMessage: 'OIDC sign-in is not set up. Set ASTRA_OIDC_ISSUER and ASTRA_OIDC_CLIENT_ID.' })
  const q = getQuery(event)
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
    throw createError({ statusCode: 400, statusMessage: 'The sign-in could not be completed. Start again from the sign-in page.' })
  }
  await session.update({ oauth: undefined })
  const form = new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri, client_id: cfg.clientId, code_verifier: pending.verifier })
  if (cfg.clientSecret) form.set('client_secret', cfg.clientSecret)
  const tokenRes = await fetch(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() })
  const tokens = (await tokenRes.json().catch(() => ({}))) as { id_token?: string }
  if (!tokenRes.ok || !tokens.id_token) throw createError({ statusCode: 502, statusMessage: 'The identity provider did not accept the sign-in. Try again.' })

  const jwksRes = await fetch(d.jwks_uri, { headers: { accept: 'application/json' } })
  const jwks = (await jwksRes.json().catch(() => null)) as JSONWebKeySet | null
  if (!jwksRes.ok || !jwks?.keys) throw createError({ statusCode: 502, statusMessage: 'The identity provider\'s signing keys could not be read.' })
  let claims: Record<string, unknown>
  try {
    claims = (await jwtVerify(tokens.id_token, createLocalJWKSet(jwks), { issuer: [cfg.issuer, `${cfg.issuer}/`], audience: cfg.clientId })).payload
  } catch {
    throw new ForbiddenError('The identity provider\'s answer could not be verified.')
  }
  if (claims.nonce !== pending.nonce || typeof claims.sub !== 'string' || !claims.sub) throw new ForbiddenError('The identity provider\'s answer could not be verified.')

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

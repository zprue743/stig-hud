import { randomBytes } from 'node:crypto'
import { createError, getQuery, sendRedirect } from 'h3'
import { signIn } from '../../utils/auth'
import { authMode, baseUrl, githubSignIn } from '../../utils/config'
import { appSession, startSession } from '../../utils/session'
import { askProvider, checkCallback, defineSignIn, SignInFailedError } from '../../utils/sign-in'

/**
 * Sign-in with GitHub or GitHub Enterprise Server. Without `code` it sends the browser to GitHub;
 * GitHub sends it back here with `code`, which is exchanged for the person's identity.
 */
export default defineSignIn(async (event, db) => {
  if (authMode() !== 'github') throw createError({ statusCode: 404 })
  const gh = githubSignIn()
  if (!gh) throw createError({ statusCode: 503, statusMessage: 'GitHub sign-in is not set up. Set GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET.' })
  const q = getQuery(event)
  const session = await appSession(event)
  const redirectUri = `${baseUrl()}/auth/github`

  checkCallback(q)
  if (typeof q.code !== 'string') {
    const state = randomBytes(24).toString('base64url')
    await session.update({ oauth: { state } })
    const to = new URL(`${gh.webUrl}/login/oauth/authorize`)
    to.search = new URLSearchParams({ client_id: gh.clientId, redirect_uri: redirectUri, state, scope: 'read:user' }).toString()
    return sendRedirect(event, to.toString())
  }

  const expected = session.data.oauth?.state
  if (!expected || q.state !== expected) throw new SignInFailedError('expired')
  const tokenRes = await askProvider(`${gh.webUrl}/login/oauth/access_token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: gh.clientId, client_secret: gh.clientSecret, code: q.code, redirect_uri: redirectUri }),
  })
  const token = (await tokenRes.json().catch(() => ({}))) as { access_token?: string }
  if (!tokenRes.ok || !token.access_token) throw new SignInFailedError('rejected', `GitHub answered ${tokenRes.status} to the code exchange`)
  const userRes = await askProvider(`${gh.apiUrl}/user`, { headers: { authorization: `Bearer ${token.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'astra' } })
  const profile = (await userRes.json().catch(() => ({}))) as { id?: number; login?: string; name?: string | null; email?: string | null }
  if (!userRes.ok || !profile.id || !profile.login) throw new SignInFailedError('rejected', `GitHub answered ${userRes.status} when asked who signed in`)

  const userId = await signIn(db, { subject: `github:${profile.id}`, login: profile.login, name: profile.name ?? profile.login, email: profile.email ?? '' }, 'github')
  await startSession(event, userId)
  return sendRedirect(event, '/')
})

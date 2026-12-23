/** Settings that come from the environment. Read on use, so a test can change them. */
export type AuthMode = 'github' | 'oidc' | 'dev'

export function authMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  const m = (env.ASTRA_AUTH_MODE ?? 'github').trim().toLowerCase()
  if (m === 'github' || m === 'oidc' || m === 'dev') return m
  throw new Error(`ASTRA_AUTH_MODE must be github, oidc or dev, not "${m}".`)
}

export function baseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.NUXT_PUBLIC_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
}

/** The secret that seals session cookies and stored credentials. */
export function appSecret(env: NodeJS.ProcessEnv = process.env): string {
  const s = env.ASTRA_SECRET ?? ''
  if (s.length < 32) throw new Error('ASTRA_SECRET must be set to at least 32 characters. Generate one with: openssl rand -base64 48')
  return s
}

export interface GithubSignIn { webUrl: string; apiUrl: string; clientId: string; clientSecret: string }
export function githubSignIn(env: NodeJS.ProcessEnv = process.env): GithubSignIn | null {
  const clientId = env.GITHUB_APP_CLIENT_ID?.trim()
  const clientSecret = env.GITHUB_APP_CLIENT_SECRET?.trim()
  if (!clientId || !clientSecret) return null
  const webUrl = (env.ASTRA_GITHUB_URL?.trim() || 'https://github.com').replace(/\/+$/, '')
  return { webUrl, apiUrl: webUrl === 'https://github.com' ? 'https://api.github.com' : `${webUrl}/api/v3`, clientId, clientSecret }
}

export interface OidcSignIn { issuer: string; clientId: string; clientSecret: string; groupsClaim: string; adminGroup: string | null }
export function oidcSignIn(env: NodeJS.ProcessEnv = process.env): OidcSignIn | null {
  const issuer = env.ASTRA_OIDC_ISSUER?.trim().replace(/\/+$/, '')
  const clientId = env.ASTRA_OIDC_CLIENT_ID?.trim()
  if (!issuer || !clientId) return null
  return {
    issuer, clientId,
    clientSecret: env.ASTRA_OIDC_CLIENT_SECRET?.trim() ?? '',
    groupsClaim: env.ASTRA_OIDC_GROUPS_CLAIM?.trim() || 'groups',
    adminGroup: env.ASTRA_OIDC_ADMIN_GROUP?.trim() || null,
  }
}

/** Problems that must stop start-up, in plain words. */
export function configProblems(env: NodeJS.ProcessEnv = process.env, hasFileAdminGroup = false): string[] {
  const problems: string[] = []
  try { appSecret(env) } catch (e) { problems.push((e as Error).message) }
  let mode: AuthMode | undefined
  try { mode = authMode(env) } catch (e) { problems.push((e as Error).message) }
  if (mode === 'oidc') {
    const o = oidcSignIn(env)
    if (!o) problems.push('ASTRA_AUTH_MODE is oidc, so ASTRA_OIDC_ISSUER and ASTRA_OIDC_CLIENT_ID must be set.')
    else if (!o.adminGroup && !hasFileAdminGroup) problems.push('With OIDC sign-in nobody would be an admin. Set ASTRA_OIDC_ADMIN_GROUP, or list admin groups in the access file.')
  }
  if (mode === 'dev' && env.NODE_ENV === 'production' && env.ASTRA_ALLOW_DEV_SIGN_IN !== '1') {
    problems.push('ASTRA_AUTH_MODE=dev signs anyone in by name. It is refused in production unless ASTRA_ALLOW_DEV_SIGN_IN=1 is also set.')
  }
  return problems
}

import type { APIRequestContext, Page } from '@playwright/test'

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

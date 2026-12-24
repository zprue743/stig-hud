import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createGitHubHost } from '../server/codehost/github'
import { createGitLabHost } from '../server/codehost/gitlab'
import type { RepoRef } from '../server/codehost/types'

// Delivery shapes follow the vendors' webhook references; they are written by hand, not recorded from a server.
interface Call { method: string; path: string; body: Record<string, unknown> | null }
type Reply = { status?: number; json?: unknown }
function fake(base: string, route: (c: Call) => Reply | undefined) {
  const calls: Call[] = []
  const impl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const call: Call = { method: init?.method ?? 'GET', path: String(input).slice(base.length), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null }
    calls.push(call)
    const r = route(call) ?? { status: 404, json: { message: 'Not Found' } }
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { impl, calls, writes: () => calls.filter((c) => c.method !== 'GET') }
}
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v))
const SECRET = 'correct-horse-battery-staple'
const HOOK = 'https://astra.example/webhooks/host/abc'

describe('GitHub webhooks', () => {
  const host = createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, fake('https://api.github.com', () => undefined).impl)
  const signed = (event: string, body: Uint8Array, secret = SECRET) => new Headers({ 'x-github-event': event, 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` })
  const push = bytes({ ref: 'refs/heads/main', after: 'c'.repeat(40), repository: { id: 7 } })

  it('reads a signed push', () => {
    expect(host.parseWebhook(signed('push', push), push, { secret: SECRET })).toEqual({ type: 'push', externalId: '7', ref: 'main', sha: 'c'.repeat(40) })
  })
  it('refuses a delivery with a forged, missing or malformed signature, or when no secret is set', () => {
    expect(host.parseWebhook(signed('push', push, 'someone-elses-secret'), push, { secret: SECRET })).toBeNull()
    expect(host.parseWebhook(new Headers({ 'x-github-event': 'push' }), push, { secret: SECRET })).toBeNull()
    expect(host.parseWebhook(new Headers({ 'x-github-event': 'push', 'x-hub-signature-256': 'sha256=zz' }), push, { secret: SECRET })).toBeNull()
    expect(host.parseWebhook(signed('push', push, ''), push, { secret: '' })).toBeNull()
  })
  it('refuses a body that was changed after signing', () => {
    const other = bytes({ ref: 'refs/heads/main', after: 'd'.repeat(40), repository: { id: 7 } })
    expect(host.parseWebhook(signed('push', push), other, { secret: SECRET })).toBeNull()
  })
  it('reads pull request events, and tells a merge from a close', () => {
    const pr = (action: string, merged = false) => bytes({ action, number: 12, pull_request: { merged, head: { sha: 'e'.repeat(40) } }, repository: { id: 7 } })
    const read = (b: Uint8Array) => host.parseWebhook(signed('pull_request', b), b, { secret: SECRET })
    expect(read(pr('opened'))).toEqual({ type: 'change_request', externalId: '7', number: 12, action: 'opened', sha: 'e'.repeat(40) })
    expect(read(pr('synchronize'))).toMatchObject({ action: 'updated' })
    expect(read(pr('reopened'))).toMatchObject({ action: 'opened' })
    expect(read(pr('closed', true))).toMatchObject({ action: 'merged' })
    expect(read(pr('closed'))).toMatchObject({ action: 'closed' })
    expect(read(pr('labeled'))).toEqual({ type: 'ignored' })
  })
  it('accepts and ignores verified events it has no use for, branch deletions and tags included', () => {
    const ping = bytes({ zen: 'Keep it logically awesome.' })
    expect(host.parseWebhook(signed('ping', ping), ping, { secret: SECRET })).toEqual({ type: 'ignored' })
    const tag = bytes({ ref: 'refs/tags/v1', after: 'c'.repeat(40), repository: { id: 7 } })
    expect(host.parseWebhook(signed('push', tag), tag, { secret: SECRET })).toEqual({ type: 'ignored' })
    const gone = bytes({ ref: 'refs/heads/old', after: '0'.repeat(40), deleted: true, repository: { id: 7 } })
    expect(host.parseWebhook(signed('push', gone), gone, { secret: SECRET })).toEqual({ type: 'ignored' })
    const junk = new TextEncoder().encode('not json')
    expect(host.parseWebhook(signed('push', junk), junk, { secret: SECRET })).toEqual({ type: 'ignored' })
  })

  const repo: RepoRef = { codeHostId: 'h', externalId: '7', fullPath: 'acme/payments' }
  it('registers a repository webhook once', async () => {
    const f = fake('https://api.github.com', (c) => (c.method === 'GET' && c.path.startsWith('/repos/acme/payments/hooks') ? { json: [] } : c.method === 'POST' && c.path === '/repos/acme/payments/hooks' ? { status: 201, json: { id: 1 } } : undefined))
    expect(await createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl).ensureWebhook(repo, HOOK, SECRET)).toBe('created')
    expect(f.writes()).toEqual([{ method: 'POST', path: '/repos/acme/payments/hooks', body: { name: 'web', active: true, events: ['push', 'pull_request'], config: { url: HOOK, content_type: 'json', secret: SECRET } } }])
    const have = fake('https://api.github.com', (c) => (c.method === 'GET' ? { json: [{ id: 1, config: { url: HOOK } }] } : undefined))
    expect(await createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, have.impl).ensureWebhook(repo, HOOK, SECRET)).toBe('exists')
    expect(have.writes()).toEqual([])
  })
  it('says the webhook must be added by hand when the token may not manage webhooks', async () => {
    const f = fake('https://api.github.com', () => ({ status: 403, json: { message: 'Resource not accessible by personal access token' } }))
    expect(await createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl).ensureWebhook(repo, HOOK, SECRET)).toBe('manual')
  })
  it('keeps one summary comment on a pull request: written once, then edited', async () => {
    const first = fake('https://api.github.com', (c) => (c.method === 'GET' ? { json: [{ id: 5, body: 'someone else' }] } : { status: 201, json: { id: 9 } }))
    await createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, first.impl).upsertComment(repo, 12, 'astra-scan', 'Two rules would become Open.')
    expect(first.writes()).toEqual([{ method: 'POST', path: '/repos/acme/payments/issues/12/comments', body: { body: 'Two rules would become Open.\n\n<!-- astra-scan -->' } }])
    const later = fake('https://api.github.com', (c) => (c.method === 'GET' ? { json: [{ id: 5, body: 'someone else' }, { id: 9, body: 'old\n\n<!-- astra-scan -->' }] } : { json: { id: 9 } }))
    await createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, later.impl).upsertComment(repo, 12, 'astra-scan', 'None now.')
    expect(later.writes()).toEqual([{ method: 'PATCH', path: '/repos/acme/payments/issues/comments/9', body: { body: 'None now.\n\n<!-- astra-scan -->' } }])
  })
})

describe('GitLab webhooks', () => {
  const api = 'https://gitlab.example.mil/api/v4'
  const host = (f = fake(api, () => undefined)) => createGitLabHost({ baseUrl: 'https://gitlab.example.mil', token: 't', fetch: f.impl })
  const push = bytes({ object_kind: 'push', ref: 'refs/heads/main', after: 'c'.repeat(40), project: { id: 31 } })
  const NOW = new Date('2026-12-24T12:00:00Z')
  const KEY = Buffer.from('a signing key of some length').toString('base64')
  const TOKEN = `whsec_${KEY}`
  const signedHeaders = (body: Uint8Array, at: Date, key = KEY, event = 'Push Hook') => {
    const ts = String(Math.floor(at.getTime() / 1000))
    const sig = createHmac('sha256', Buffer.from(key, 'base64')).update(`msg-1.${ts}.`).update(body).digest('base64')
    return new Headers({ 'x-gitlab-event': event, 'webhook-id': 'msg-1', 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` })
  }

  it('reads a push that carries the right secret token', () => {
    expect(host().parseWebhook(new Headers({ 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': SECRET }), push, { secret: SECRET }, NOW)).toEqual({ type: 'push', externalId: '31', ref: 'main', sha: 'c'.repeat(40) })
  })
  it('refuses a wrong or missing secret token', () => {
    expect(host().parseWebhook(new Headers({ 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': 'guess' }), push, { secret: SECRET }, NOW)).toBeNull()
    expect(host().parseWebhook(new Headers({ 'x-gitlab-event': 'Push Hook' }), push, { secret: SECRET }, NOW)).toBeNull()
    expect(host().parseWebhook(new Headers({ 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': '' }), push, { secret: '' }, NOW)).toBeNull()
  })
  it('checks the signature when a signing token is set, and then the secret token alone is not enough', () => {
    expect(host().parseWebhook(signedHeaders(push, NOW), push, { secret: SECRET, signingToken: TOKEN }, NOW)).toMatchObject({ type: 'push' })
    expect(host().parseWebhook(signedHeaders(push, NOW, Buffer.from('another key').toString('base64')), push, { secret: SECRET, signingToken: TOKEN }, NOW)).toBeNull()
    expect(host().parseWebhook(new Headers({ 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': SECRET }), push, { secret: SECRET, signingToken: TOKEN }, NOW)).toBeNull()
  })
  it('refuses a signed delivery whose timestamp is more than five minutes old or ahead', () => {
    const old = new Date(NOW.getTime() - 6 * 60_000)
    expect(host().parseWebhook(signedHeaders(push, old), push, { secret: SECRET, signingToken: TOKEN }, NOW)).toBeNull()
    expect(host().parseWebhook(signedHeaders(push, new Date(NOW.getTime() + 6 * 60_000)), push, { secret: SECRET, signingToken: TOKEN }, NOW)).toBeNull()
    expect(host().parseWebhook(signedHeaders(push, new Date(NOW.getTime() - 4 * 60_000)), push, { secret: SECRET, signingToken: TOKEN }, NOW)).toMatchObject({ type: 'push' })
  })
  it('reads merge request events', () => {
    const mr = (action: string) => bytes({ object_kind: 'merge_request', project: { id: 31 }, object_attributes: { iid: 4, action, last_commit: { id: 'e'.repeat(40) } } })
    const read = (b: Uint8Array) => host().parseWebhook(new Headers({ 'x-gitlab-event': 'Merge Request Hook', 'x-gitlab-token': SECRET }), b, { secret: SECRET }, NOW)
    expect(read(mr('open'))).toEqual({ type: 'change_request', externalId: '31', number: 4, action: 'opened', sha: 'e'.repeat(40) })
    expect(read(mr('reopen'))).toMatchObject({ action: 'opened' })
    expect(read(mr('update'))).toMatchObject({ action: 'updated' })
    expect(read(mr('merge'))).toMatchObject({ action: 'merged' })
    expect(read(mr('close'))).toMatchObject({ action: 'closed' })
    expect(read(mr('approved'))).toEqual({ type: 'ignored' })
  })

  const repo: RepoRef = { codeHostId: 'h', externalId: '31', fullPath: 'platform/payments/api' }
  it('registers a project webhook once, and says when it must be added by hand', async () => {
    const f = fake(api, (c) => (c.method === 'GET' && c.path.startsWith('/projects/31/hooks') ? { json: [] } : c.method === 'POST' && c.path === '/projects/31/hooks' ? { status: 201, json: { id: 1 } } : undefined))
    expect(await host(f).ensureWebhook(repo, HOOK, SECRET)).toBe('created')
    expect(f.writes()).toEqual([{ method: 'POST', path: '/projects/31/hooks', body: { url: HOOK, token: SECRET, push_events: true, merge_requests_events: true, enable_ssl_verification: true } }])
    expect(await host(fake(api, (c) => (c.method === 'GET' ? { json: [{ id: 1, url: HOOK }] } : undefined))).ensureWebhook(repo, HOOK, SECRET)).toBe('exists')
    expect(await host(fake(api, () => ({ status: 403, json: { message: '403 Forbidden' } }))).ensureWebhook(repo, HOOK, SECRET)).toBe('manual')
  })
  it('keeps one summary note on a merge request: written once, then edited', async () => {
    const first = fake(api, (c) => (c.method === 'GET' ? { json: [] } : { status: 201, json: { id: 9 } }))
    await host(first).upsertComment(repo, 4, 'astra-scan', 'Two rules would become Open.')
    expect(first.writes()).toEqual([{ method: 'POST', path: '/projects/31/merge_requests/4/notes', body: { body: 'Two rules would become Open.\n\n<!-- astra-scan -->' } }])
    const later = fake(api, (c) => (c.method === 'GET' ? { json: [{ id: 9, body: 'old\n\n<!-- astra-scan -->' }] } : { json: { id: 9 } }))
    await host(later).upsertComment(repo, 4, 'astra-scan', 'None now.')
    expect(later.writes()).toEqual([{ method: 'PUT', path: '/projects/31/merge_requests/4/notes/9', body: { body: 'None now.\n\n<!-- astra-scan -->' } }])
  })
})

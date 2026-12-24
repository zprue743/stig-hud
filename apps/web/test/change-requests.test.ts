import { describe, expect, it } from 'vitest'
import { createGitHubHost } from '../server/codehost/github'
import { createGitLabHost } from '../server/codehost/gitlab'
import { CodeHostError, type ChangeRequestInput, type RepoRef } from '../server/codehost/types'

// Response shapes follow the vendors' REST API references; they are written by hand, not recorded from a server.
interface Call { method: string; path: string; body: Record<string, unknown> | null }
type Reply = { status?: number; json?: unknown }
function fake(base: string, route: (c: Call) => Reply | undefined) {
  const calls: Call[] = []
  const impl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input)
    const call: Call = { method: init?.method ?? 'GET', path: url.slice(base.length), body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null }
    calls.push(call)
    const r = route(call) ?? { status: 404, json: { message: 'Not Found' } }
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { impl, calls, writes: () => calls.filter((c) => c.method !== 'GET') }
}

const input: ChangeRequestInput = {
  branch: 'stig/V-222607-parameterize-report-queries', base: 'main', baseSha: 'base111', title: 'Parameterize report queries', body: 'Body text', draft: true, labels: ['stig'],
  files: [
    { path: 'src/reports.js', content: 'fixed\n', existed: true },
    { path: 'test/reports.test.js', content: 'test()\n', existed: false },
    { path: 'src/old.js', content: null, existed: true },
  ],
}

describe('GitHub pull requests', () => {
  const repo: RepoRef = { codeHostId: 'h', externalId: '1', fullPath: 'acme/payments' }
  const api = 'https://api.github.com'
  const routes = (over: (c: Call) => Reply | undefined = () => undefined) => fake(api, (c) => over(c) ?? (
    c.method === 'GET' && c.path === '/repos/acme/payments/git/commits/base111' ? { json: { sha: 'base111', tree: { sha: 'tree000' } } }
      : c.method === 'GET' && c.path.startsWith('/repos/acme/payments/git/trees/tree000') ? { json: { truncated: false, tree: [{ path: 'src/reports.js', mode: '100755', type: 'blob' }, { path: 'src/old.js', mode: '100644', type: 'blob' }] } }
        : c.path === '/repos/acme/payments/git/blobs' ? { status: 201, json: { sha: `blob-${String(c.body!.content).length}` } }
          : c.path === '/repos/acme/payments/git/trees' ? { status: 201, json: { sha: 'tree111' } }
            : c.path === '/repos/acme/payments/git/commits' ? { status: 201, json: { sha: 'commit111' } }
              : c.path === '/repos/acme/payments/git/refs' ? { status: 201, json: { ref: c.body!.ref } }
                : c.method === 'POST' && c.path === '/repos/acme/payments/pulls' ? { status: 201, json: { number: 42, html_url: 'https://github.com/acme/payments/pull/42', state: 'open', draft: true, merged: false } }
                  : c.path === '/repos/acme/payments/issues/42/labels' ? { json: [] }
                    : undefined))

  it('creates blobs, a tree, a commit, a branch and the pull request, in that order', async () => {
    const f = routes()
    const cr = await createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl).openChangeRequest(repo, input)
    expect(cr).toEqual({ number: 42, url: 'https://github.com/acme/payments/pull/42', state: 'open', draft: true })
    expect(f.writes().map((c) => c.path.replace('/repos/acme/payments', ''))).toEqual(['/git/blobs', '/git/blobs', '/git/trees', '/git/commits', '/git/refs', '/pulls', '/issues/42/labels'])
    const tree = f.writes()[2]!.body as { base_tree: string; tree: { path: string; mode: string; sha: string | null }[] }
    expect(tree.base_tree).toBe('tree000')
    // An existing file keeps its mode (here executable); a deleted file is a null entry.
    expect(tree.tree).toEqual([
      { path: 'src/reports.js', mode: '100755', type: 'blob', sha: 'blob-6' },
      { path: 'test/reports.test.js', mode: '100644', type: 'blob', sha: 'blob-7' },
      { path: 'src/old.js', mode: '100644', type: 'blob', sha: null },
    ])
    expect(f.writes()[3]!.body).toMatchObject({ message: 'Parameterize report queries', tree: 'tree111', parents: ['base111'] })
    expect(f.writes()[4]!.body).toEqual({ ref: 'refs/heads/stig/V-222607-parameterize-report-queries', sha: 'commit111' })
    expect(f.writes()[5]!.body).toEqual({ title: 'Parameterize report queries', body: 'Body text', head: 'stig/V-222607-parameterize-report-queries', base: 'main', draft: true })
  })

  it('still opens the pull request when labels cannot be added', async () => {
    const f = routes((c) => (c.path.endsWith('/labels') ? { status: 403, json: { message: 'Resource not accessible' } } : undefined))
    expect((await createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl).openChangeRequest(repo, input)).number).toBe(42)
  })

  it('says the branch already exists instead of failing obscurely', async () => {
    const f = routes((c) => (c.path.endsWith('/git/refs') ? { status: 422, json: { message: 'Reference already exists' } } : undefined))
    await expect(createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl).openChangeRequest(repo, input)).rejects.toThrow(/already exists/i)
    expect(f.writes().some((c) => c.path.endsWith('/pulls'))).toBe(false)
  })

  it('explains a refusal to write as a missing permission', async () => {
    const f = routes((c) => (c.path.endsWith('/git/blobs') ? { status: 403, json: { message: 'Resource not accessible by integration' } } : undefined))
    const err = await createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl).openChangeRequest(repo, input).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CodeHostError)
    expect((err as CodeHostError).message).toMatch(/Contents: Read and write/)
  })

  it('reads a pull request back as open, merged or closed', async () => {
    const one = (json: unknown) => createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, fake(api, () => ({ json })).impl).getChangeRequest(repo, 42)
    expect(await one({ number: 42, html_url: 'u', state: 'open', draft: false, merged: false })).toEqual({ number: 42, url: 'u', state: 'open', draft: false })
    expect((await one({ number: 42, html_url: 'u', state: 'closed', draft: false, merged: true })).state).toBe('merged')
    expect((await one({ number: 42, html_url: 'u', state: 'closed', draft: false, merged: false })).state).toBe('closed')
  })
})

describe('GitLab merge requests', () => {
  const repo: RepoRef = { codeHostId: 'h', externalId: '314', fullPath: 'platform/payments/api' }
  const api = 'https://gitlab.example/api/v4'
  const noQueue = { run: <T>(_k: string, fn: () => Promise<T>) => fn() }
  const host = (f: { impl: typeof fetch }) => createGitLabHost({ baseUrl: 'https://gitlab.example', token: 'glpat-x', fetch: f.impl, queue: noQueue, sleep: async () => undefined })
  const mr = { iid: 7, web_url: 'https://gitlab.example/platform/payments/api/-/merge_requests/7', state: 'opened', draft: true }

  it('writes one commit on a new branch from the base commit, then opens a draft merge request', async () => {
    const f = fake(api, (c) => (c.path === '/projects/314/repository/commits' ? { status: 201, json: { id: 'commit111' } } : c.path === '/projects/314/merge_requests' ? { status: 201, json: mr } : undefined))
    expect(await host(f).openChangeRequest(repo, input)).toEqual({ number: 7, url: mr.web_url, state: 'open', draft: true })
    expect(f.writes().map((c) => c.path)).toEqual(['/projects/314/repository/commits', '/projects/314/merge_requests'])
    expect(f.writes()[0]!.body).toEqual({
      branch: 'stig/V-222607-parameterize-report-queries', start_sha: 'base111', commit_message: 'Parameterize report queries',
      actions: [
        { action: 'update', file_path: 'src/reports.js', content: 'fixed\n' },
        { action: 'create', file_path: 'test/reports.test.js', content: 'test()\n' },
        { action: 'delete', file_path: 'src/old.js' },
      ],
    })
    expect(f.writes()[1]!.body).toEqual({ source_branch: 'stig/V-222607-parameterize-report-queries', target_branch: 'main', title: 'Draft: Parameterize report queries', description: 'Body text', labels: 'stig', remove_source_branch: true })
  })

  it('explains a refusal to write as a missing scope or role', async () => {
    const f = fake(api, (c) => (c.path === '/projects/314/repository/commits' ? { status: 403, json: { message: '403 Forbidden' } } : undefined))
    await expect(host(f).openChangeRequest(repo, input)).rejects.toThrow(/api scope.*Developer/s)
  })

  it('reads a merge request back as open, merged or closed', async () => {
    const one = (json: unknown) => host(fake(api, () => ({ json }))).getChangeRequest(repo, 7)
    expect(await one({ ...mr, draft: false })).toEqual({ number: 7, url: mr.web_url, state: 'open', draft: false })
    expect((await one({ ...mr, state: 'merged' })).state).toBe('merged')
    expect((await one({ ...mr, state: 'closed' })).state).toBe('closed')
    expect((await one({ ...mr, state: 'locked' })).state).toBe('open')
  })
})

describe('whether a connection can open change requests', () => {
  it('a GitLab token with the api scope can; a read-only token cannot, and the reason is given', async () => {
    const api = 'https://gitlab.example/api/v4'
    const noQueue = { run: <T>(_k: string, fn: () => Promise<T>) => fn() }
    const probe = (scopes: string[]) => createGitLabHost({
      baseUrl: 'https://gitlab.example', token: 'glpat-x', queue: noQueue, sleep: async () => undefined,
      fetch: fake(api, (c) => (c.path === '/version' ? { json: { version: '18.1.0' } } : c.path === '/personal_access_tokens/self' ? { json: { scopes, expires_at: null } } : c.path.startsWith('/projects?') ? { json: [] } : undefined)).impl,
    }).probe()
    expect((await probe(['api'])).write).toBe(true)
    const readOnly = await probe(['read_api', 'read_repository'])
    expect(readOnly.write).toBe(false)
    expect(readOnly.missing.join(' ')).toMatch(/merge requests.*api scope.*Developer/s)
  })

  it('a GitHub token can when it may push to the repositories it sees', async () => {
    const api = 'https://api.github.com'
    const probe = (push: boolean) => createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, fake(api, (c) => (c.path.startsWith('/user/repos') ? { json: [{ id: 1, full_name: 'acme/payments', default_branch: 'main', private: true, permissions: { push } }] } : undefined)).impl).probe()
    expect((await probe(true)).write).toBe(true)
    const no = await probe(false)
    expect(no.write).toBe(false)
    expect(no.missing.join(' ')).toMatch(/pull requests/i)
  })

  it('the GitHub App manifest asks for write access only when fixes are wanted', async () => {
    const { githubManifest } = await import('../server/codehost/github')
    expect(githubManifest({ name: 'ASTRA', appUrl: 'https://astra.example', state: 's' }).default_permissions).toEqual({ contents: 'read', pull_requests: 'read', metadata: 'read' })
    expect(githubManifest({ name: 'ASTRA', appUrl: 'https://astra.example', state: 's', allowFixes: true }).default_permissions).toEqual({ contents: 'write', pull_requests: 'write', metadata: 'read' })
  })
})

describe('reading one file at a commit', () => {
  const b64 = (t: string) => Buffer.from(t).toString('base64')
  it('GitHub: returns the text, and null when the file is not there', async () => {
    const f = fake('https://api.github.com', (c) => (c.path === '/repos/acme/payments/contents/.stig/asd.cklb?ref=base111' ? { json: { type: 'file', encoding: 'base64', content: `${b64('{"a":1}').slice(0, 4)}\n${b64('{"a":1}').slice(4)}` } } : undefined))
    const host = createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl)
    const repo: RepoRef = { codeHostId: 'h', externalId: '1', fullPath: 'acme/payments' }
    expect(await host.readFile(repo, 'base111', '.stig/asd.cklb')).toBe('{"a":1}')
    expect(await host.readFile(repo, 'base111', '.stig/missing.md')).toBeNull()
  })
  it('GitLab: returns the text, and null when the file is not there', async () => {
    const f = fake('https://gitlab.example.mil/api/v4', (c) => (c.path === '/projects/31/repository/files/.stig%2Fasd.cklb?ref=base111' ? { json: { encoding: 'base64', content: b64('{"a":1}') } } : undefined))
    const host = createGitLabHost({ baseUrl: 'https://gitlab.example.mil', token: 't', fetch: f.impl })
    const repo: RepoRef = { codeHostId: 'h', externalId: '31', fullPath: 'platform/payments/api' }
    expect(await host.readFile(repo, 'base111', '.stig/asd.cklb')).toBe('{"a":1}')
    expect(await host.readFile(repo, 'base111', '.stig/missing.md')).toBeNull()
  })
})

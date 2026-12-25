import { generateKeyPairSync } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { pack } from 'tar-stream'
import { describe, expect, it } from 'vitest'
import { compareCommits, touchedPaths } from '../server/codehost/compare'
import { createGitHubHost, githubApiUrl } from '../server/codehost/github'
import { fetchSnapshot } from '../server/codehost/snapshot'
import { CodeHostError, type RepoRef } from '../server/codehost/types'

const repo: RepoRef = { codeHostId: 'h1', externalId: '42', fullPath: 'acme/payments-api' }

interface Call { method: string; url: string; auth: string | null }
type Route = (call: Call) => { status?: number; json?: unknown; bytes?: Uint8Array; headers?: Record<string, string> } | undefined
function fake(route: Route) {
  const calls: Call[] = []
  const impl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const call = { method: init?.method ?? 'GET', url: String(input), auth: new Headers(init?.headers).get('authorization') }
    calls.push(call)
    const r = route(call) ?? { status: 404, json: { message: 'Not Found' } }
    return new Response(r.bytes ? Buffer.from(r.bytes) : JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: r.headers })
  }) as typeof fetch
  return { impl, calls }
}
async function tarball(files: Record<string, string>): Promise<Uint8Array> {
  const p = pack()
  const chunks: Buffer[] = []
  p.on('data', (c) => { chunks.push(c as Buffer) })
  const done = new Promise<void>((resolve) => p.on('end', resolve))
  for (const [name, content] of Object.entries(files)) p.entry({ name: `acme-payments-api-abc123/${name}` }, content)
  p.finalize()
  await done
  return gzipSync(Buffer.concat(chunks))
}

describe('GitHub URLs', () => {
  it('uses api.github.com for github.com and /api/v3 on an Enterprise Server', () => {
    expect(githubApiUrl('https://github.com')).toBe('https://api.github.com')
    expect(githubApiUrl('https://github.com/')).toBe('https://api.github.com')
    expect(githubApiUrl('https://ghe.example')).toBe('https://ghe.example/api/v3')
    expect(githubApiUrl('https://ghe.example/')).toBe('https://ghe.example/api/v3')
  })

  it('sends every request, the archive included, to the connection\'s own host', async () => {
    const f = fake((c) => {
      if (c.url.endsWith('/commits/main')) return { json: { sha: 'abc123' } }
      if (c.url.includes('/tarball/')) return { bytes: new Uint8Array([1, 2, 3]) }
      if (c.url.includes('/user/repos')) return { json: [{ id: 42, full_name: 'acme/payments-api', default_branch: 'main', private: true }] }
      if (c.url.includes('/compare/')) return { json: { files: [], commits: [] } }
      return undefined
    })
    const host = createGitHubHost({ baseUrl: 'https://ghe.example', token: 'ghp_x' }, f.impl)
    await host.listRepositories()
    expect(await host.resolveRef(repo, 'main')).toBe('abc123')
    expect([...(await host.fetchArchive(repo, 'abc123'))]).toEqual([1, 2, 3])
    await host.compare(repo, 'a', 'b')
    expect(f.calls.every((c) => c.url.startsWith('https://ghe.example/api/v3/'))).toBe(true)
    expect(f.calls.map((c) => c.url)).toContain('https://ghe.example/api/v3/repos/acme/payments-api/tarball/abc123')
    expect(f.calls.every((c) => c.auth === 'Bearer ghp_x')).toBe(true)
    const links = host.links(repo)
    expect(links.file('src/a b.ts', 'abc123', 12)).toBe('https://ghe.example/acme/payments-api/blob/abc123/src/a%20b.ts#L12')
    expect(links.commit('abc123')).toBe('https://ghe.example/acme/payments-api/commit/abc123')
  })
})

describe('GitHub host', () => {
  it('lists repositories and filters by the query', async () => {
    const f = fake(() => ({ json: [{ id: 1, full_name: 'acme/payments-api', default_branch: 'main', private: true }, { id: 2, full_name: 'acme/site', default_branch: 'trunk', private: false }] }))
    const host = createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl)
    expect(await host.listRepositories()).toEqual([
      { externalId: '1', fullPath: 'acme/payments-api', defaultBranch: 'main', private: true },
      { externalId: '2', fullPath: 'acme/site', defaultBranch: 'trunk', private: false },
    ])
    expect((await host.listRepositories('SITE')).map((r) => r.fullPath)).toEqual(['acme/site'])
    expect(f.calls[0]!.url).toMatch(/^https:\/\/api\.github\.com\/user\/repos\?/)
  })

  it('says a branch does not exist when GitHub answers 422 for its name', async () => {
    const f = fake(() => ({ status: 422, json: { message: 'No commit found for SHA: nope' } }))
    const host = createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl)
    await expect(host.resolveRef({ codeHostId: 'h', externalId: '1', fullPath: 'acme/site' }, 'nope')).rejects.toMatchObject({ code: 'not_found', message: expect.stringContaining('no branch, tag or commit "nope"') })
  })

  it('maps a comparison to files and commits', async () => {
    const f = fake(() => ({ json: {
      files: [{ filename: 'a.ts', status: 'modified' }, { filename: 'b.ts', status: 'added' }, { filename: 'c.ts', status: 'removed' }, { filename: 'd.ts', status: 'renamed', previous_filename: 'old-d.ts' }, { filename: 'e.ts', status: 'changed' }],
      commits: [{ sha: 's1', commit: { message: 'Fix session timeout', author: { name: 'R. Alvarez', date: '2026-12-01T10:00:00Z' } } }],
    } }))
    const host = createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl)
    const c = await host.compare(repo, 'old', 'new')
    expect(c.files.map((x) => x.status)).toEqual(['modified', 'added', 'removed', 'renamed', 'modified'])
    expect(c.incomplete).toBe(false)
    expect(touchedPaths(c)).toEqual(['a.ts', 'b.ts', 'c.ts', 'old-d.ts', 'd.ts', 'e.ts'])
    expect(c.commits).toEqual([{ sha: 's1', author: 'R. Alvarez', date: '2026-12-01T10:00:00Z', message: 'Fix session timeout', paths: [] }])
    expect(f.calls[0]!.url).toContain('/repos/acme/payments-api/compare/old...new')
  })

  it('says when a comparison has as many files as GitHub ever lists, so more may have changed', async () => {
    const f = fake(() => ({ json: { files: Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}.ts`, status: 'modified' })), commits: [] } }))
    const host = createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl)
    expect((await host.compare(repo, 'old', 'new')).incomplete).toBe(true)
    await expect(compareCommits(host, repo, 'old', 'new')).rejects.toMatchObject({ code: 'too_large' })
  })

  it('maps failures to error codes', async () => {
    const cases: [number, Record<string, string>, string][] = [
      [401, {}, 'unauthorized'], [403, {}, 'forbidden'], [404, {}, 'not_found'], [429, {}, 'rate_limited'],
      [403, { 'x-ratelimit-remaining': '0' }, 'rate_limited'], [500, {}, 'unreachable'],
    ]
    for (const [status, headers, code] of cases) {
      const host = createGitHubHost({ baseUrl: 'https://github.com', token: 'SECRET-TOKEN' }, fake(() => ({ status, headers, json: { message: 'nope' } })).impl)
      const e = await host.resolveRef(repo, 'main').catch((x: unknown) => x)
      expect(e, String(status)).toBeInstanceOf(CodeHostError)
      expect((e as CodeHostError).code, String(status)).toBe(code)
      expect((e as CodeHostError).message).not.toContain('SECRET-TOKEN')
    }
    const down = createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, (async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch)
    expect(((await down.resolveRef(repo, 'main').catch((x: unknown) => x)) as CodeHostError).code).toBe('unreachable')
  })

  it('acts as a GitHub App installation, asking for a token once', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
    const f = fake((c) => {
      if (c.url.endsWith('/app/installations/77/access_tokens')) return { status: 201, json: { token: 'ghs_install', expires_at: new Date(Date.now() + 3600_000).toISOString() } }
      if (c.url.includes('/installation/repositories')) return { json: { repositories: [{ id: 1, full_name: 'acme/payments-api', default_branch: 'main', private: true }] } }
      if (c.url.endsWith('/commits/main')) return { json: { sha: 'abc' } }
      return undefined
    })
    const host = createGitHubHost({ baseUrl: 'https://github.com', appId: '123', privateKey, installationId: 77 }, f.impl)
    expect((await host.listRepositories()).map((r) => r.fullPath)).toEqual(['acme/payments-api'])
    await host.resolveRef(repo, 'main')
    const tokenCalls = f.calls.filter((c) => c.url.endsWith('/access_tokens'))
    expect(tokenCalls).toHaveLength(1)
    expect(tokenCalls[0]!.method).toBe('POST')
    expect(tokenCalls[0]!.auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)
    expect(f.calls.filter((c) => !c.url.endsWith('/access_tokens')).every((c) => c.auth === 'Bearer ghs_install')).toBe(true)
  })

  it('reports what a GitHub App is missing', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
    const f = fake((c) => {
      if (c.url.endsWith('/meta')) return { json: { installed_version: '3.19.2' } }
      if (c.url.endsWith('/app')) return { json: { permissions: { contents: 'read', metadata: 'read' }, events: ['push'] } }
      if (c.url.endsWith('/access_tokens')) return { status: 201, json: { token: 't', expires_at: new Date(Date.now() + 3600_000).toISOString() } }
      if (c.url.includes('/installation/repositories')) return { json: { repositories: [] } }
      return undefined
    })
    const result = await createGitHubHost({ baseUrl: 'https://ghe.example', appId: '1', privateKey, installationId: 5 }, f.impl).probe()
    expect(result).toMatchObject({ version: '3.19.2', read: true, write: false, webhooks: false })
    expect(result.missing.join('\n')).toMatch(/Pull requests: Read and write/)
    expect(result.missing.join('\n')).toMatch(/Webhook events/)
  })

  it('reports a token that cannot read', async () => {
    const result = await createGitHubHost({ baseUrl: 'https://github.com', token: 'bad' }, fake(() => ({ status: 401, json: { message: 'Bad credentials' } })).impl).probe()
    expect(result.read).toBe(false)
    expect(result.missing[0]).toMatch(/did not accept the credentials/)
  })

  it('needs credentials', () => {
    expect(() => createGitHubHost({ baseUrl: 'https://github.com' })).toThrow(CodeHostError)
  })
})

describe('fetchSnapshot', () => {
  it('unpacks the archive of one commit, leaving out excluded files', async () => {
    const data = await tarball({ 'src/app.ts': 'export const a = 1', '.env': 'KEY=1' })
    const f = fake((c) => (c.url.endsWith('/tarball/abc123') ? { bytes: data } : undefined))
    const host = createGitHubHost({ baseUrl: 'https://github.com', token: 't' }, f.impl)
    const ws = await fetchSnapshot(host, repo, 'abc123', { exclude: ['.env*'] })
    try {
      expect(ws.list().map((x) => x.path)).toEqual(['src/app.ts'])
      expect(ws.read('src/app.ts')).toBe('export const a = 1')
    } finally {
      await ws.dispose()
    }
  })
})

describe('vendor names stay inside server/codehost', () => {
  // Sign-in has its own GitHub settings in utils/config.ts; that is identity, not code access.
  const ALLOWED = new Set(['server/utils/config.ts'])
  const VENDOR = /octokit|api\.github\.com|\/api\/v3|\/api\/v4|gitlab\.com/i
  const root = path.join(import.meta.dirname, '..')
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(path.join(root, dir))) {
      const rel = `${dir}/${name}`
      if (statSync(path.join(root, rel)).isDirectory()) walk(rel, out)
      else if (/\.(ts|vue)$/.test(name)) out.push(rel)
    }
    return out
  }
  it('no file outside it names a code host API', () => {
    const offenders = [...walk('server'), ...walk('app')]
      .filter((f) => !f.startsWith('server/codehost/') && !ALLOWED.has(f))
      .filter((f) => VENDOR.test(readFileSync(path.join(root, f), 'utf8')))
    expect(offenders).toEqual([])
  })
})

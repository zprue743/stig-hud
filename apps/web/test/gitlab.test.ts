import { gzipSync } from 'node:zlib'
import { Workspace } from '@astra/ai'
import { pack } from 'tar-stream'
import { describe, expect, it } from 'vitest'
import { createGitLabHost } from '../server/codehost/gitlab'
import { createArchiveQueue } from '../server/codehost/queue'
import { CodeHostError, type RepoRef } from '../server/codehost/types'

// Response shapes follow GitLab's REST API reference; they are written by hand, not recorded from an instance.
const TOKEN = 'glpat-SECRETTOKEN'
const repo: RepoRef = { codeHostId: 'h', externalId: '314', fullPath: 'platform/payments/api' }
const project = (id: number, path: string, extra: Record<string, unknown> = {}) => ({ id, path_with_namespace: path, default_branch: 'main', visibility: 'private', ...extra })

interface Call { url: string; token: string | null }
type Reply = { status?: number; json?: unknown; bytes?: Uint8Array; headers?: Record<string, string> }
function fake(route: (c: Call, n: number) => Reply | undefined) {
  const calls: Call[] = []
  const impl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const call = { url: String(input), token: new Headers(init?.headers).get('private-token') }
    calls.push(call)
    const r = route(call, calls.length) ?? { status: 404, json: { message: '404 Not Found' } }
    return new Response(r.bytes ? Buffer.from(r.bytes) : JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: r.headers })
  }) as typeof fetch
  return { impl, calls }
}
const noQueue = { run: <T>(_k: string, fn: () => Promise<T>) => fn() }
const host = (f: { impl: typeof fetch }, baseUrl = 'https://gitlab.example') => createGitLabHost({ baseUrl, token: TOKEN, fetch: f.impl, queue: noQueue, sleep: async () => undefined })

async function tarball(files: Record<string, string>): Promise<Uint8Array> {
  const p = pack()
  const chunks: Buffer[] = []
  p.on('data', (c) => { chunks.push(c as Buffer) })
  const done = new Promise<void>((resolve) => p.on('end', resolve))
  for (const [name, content] of Object.entries(files)) p.entry({ name: `api-0a1b2c-0a1b2c/${name}` }, content)
  p.finalize()
  await done
  return gzipSync(Buffer.concat(chunks))
}

describe('GitLab host', () => {
  it('pages through the projects the token is a member of', async () => {
    const f = fake((c) => {
      if (!c.url.includes('/projects?')) return undefined
      return /&page=1(&|$)/.test(c.url) ? { json: [project(314, 'platform/payments/api')], headers: { 'x-next-page': '2' } } : { json: [project(315, 'platform/site', { visibility: 'public', default_branch: null })], headers: { 'x-next-page': '' } }
    })
    expect(await host(f).listRepositories()).toEqual([
      { externalId: '314', fullPath: 'platform/payments/api', defaultBranch: 'main', private: true },
      { externalId: '315', fullPath: 'platform/site', defaultBranch: 'main', private: false },
    ])
    expect(f.calls).toHaveLength(2)
    expect(f.calls[0]!.url).toMatch(/^https:\/\/gitlab\.example\/api\/v4\/projects\?membership=true/)
    expect(f.calls.every((c) => c.token === TOKEN)).toBe(true)
  })

  it('resolves a branch to its commit', async () => {
    const f = fake((c) => (c.url.endsWith('/projects/314/repository/commits/main') ? { json: { id: '0a1b2c' } } : undefined))
    expect(await host(f).resolveRef(repo, 'main')).toBe('0a1b2c')
  })

  it('downloads an archive without LFS objects, which loads as a workspace', async () => {
    const data = await tarball({ 'src/app.rb': 'puts 1' })
    const f = fake((c) => (c.url.includes('/repository/archive.tar.gz') ? { bytes: data } : undefined))
    const bytes = await host(f).fetchArchive(repo, '0a1b2c')
    expect(f.calls[0]!.url).toBe('https://gitlab.example/api/v4/projects/314/repository/archive.tar.gz?sha=0a1b2c&include_lfs_blobs=false')
    const ws = await Workspace.fromTarGz(bytes, { exclude: [], maxFileBytes: 1000 })
    try {
      expect(ws.list().map((x) => x.path)).toEqual(['src/app.rb'])
    } finally {
      await ws.dispose()
    }
  })

  it('maps a comparison to files and commits', async () => {
    const d = (o: Record<string, unknown>) => ({ old_path: 'x', new_path: 'x', new_file: false, deleted_file: false, renamed_file: false, ...o })
    const f = fake(() => ({ json: {
      diffs: [d({ new_path: 'a.rb' }), d({ new_path: 'b.rb', new_file: true }), d({ new_path: 'c.rb', deleted_file: true }), d({ old_path: 'd.rb', new_path: 'e.rb', renamed_file: true })],
      commits: [{ id: 's1', author_name: 'R. Alvarez', committed_date: '2026-12-01T10:00:00.000Z', message: 'Tighten session timeout\n' }],
    } }))
    const c = await host(f).compare(repo, 'old', 'new')
    expect(c.files).toEqual([{ path: 'a.rb', status: 'modified' }, { path: 'b.rb', status: 'added' }, { path: 'c.rb', status: 'removed' }, { path: 'e.rb', status: 'renamed', from: 'd.rb' }])
    expect(c.incomplete).toBe(false)
    const cut = fake(() => ({ json: { diffs: [d({ new_path: 'a.rb' })], commits: [], compare_timeout: true } }))
    expect((await host(cut).compare(repo, 'old', 'new')).incomplete).toBe(true)
    expect(c.commits).toEqual([{ sha: 's1', author: 'R. Alvarez', date: '2026-12-01T10:00:00.000Z', message: 'Tighten session timeout\n', paths: [] }])
    expect(f.calls[0]!.url).toBe('https://gitlab.example/api/v4/projects/314/repository/compare?from=old&to=new')
  })

  it('keeps a path prefix in the base URL, and uses the encoded path when there is no project ID', async () => {
    const f = fake(() => ({ json: { id: 'abc' } }))
    const h = host(f, 'https://host.example/gitlab/')
    await h.resolveRef({ ...repo, externalId: '' }, 'main')
    expect(f.calls[0]!.url).toBe('https://host.example/gitlab/api/v4/projects/platform%2Fpayments%2Fapi/repository/commits/main')
    expect(h.links(repo).file('src/a.ts', 'abc', 12)).toBe('https://host.example/gitlab/platform/payments/api/-/blob/abc/src/a.ts#L12')
    expect(h.links(repo).commit('abc')).toBe('https://host.example/gitlab/platform/payments/api/-/commit/abc')
  })

  it('maps failures to error codes and never puts the token in a message', async () => {
    for (const [status, code] of [[401, 'unauthorized'], [403, 'forbidden'], [404, 'not_found'], [500, 'unreachable']] as const) {
      const e = await host(fake(() => ({ status, json: { message: `denied for ${TOKEN}` } }))).resolveRef(repo, 'main').catch((x: unknown) => x)
      expect((e as CodeHostError).code, String(status)).toBe(code)
    }
    const e = await host(fake(() => ({ status: 401, json: { error: 'invalid_token' } }))).resolveRef(repo, 'main').catch((x: unknown) => x)
    expect((e as Error).message).not.toContain(TOKEN)
  })

  it('waits once when told to slow down, then gives up', async () => {
    const waits: number[] = []
    const once = fake((_c, n) => (n === 1 ? { status: 429, headers: { 'retry-after': '7' }, json: {} } : { json: { id: 'abc' } }))
    const h = createGitLabHost({ baseUrl: 'https://gitlab.example', token: TOKEN, fetch: once.impl, queue: noQueue, sleep: async (ms) => { waits.push(ms) } })
    expect(await h.resolveRef(repo, 'main')).toBe('abc')
    expect(waits).toEqual([7000])

    const always = fake(() => ({ status: 429, headers: { 'retry-after': '1' }, json: {} }))
    const e = await host(always).resolveRef(repo, 'main').catch((x: unknown) => x)
    expect((e as CodeHostError).code).toBe('rate_limited')
    expect(always.calls).toHaveLength(2)
  })

  it('probes the version, the token expiry and whether code can be read', async () => {
    const ok = fake((c) => {
      if (c.url.endsWith('/version')) return { json: { version: '19.4.1-ee' } }
      if (c.url.endsWith('/personal_access_tokens/self')) return { json: { expires_at: '2027-03-01' } }
      if (c.url.includes('/projects?')) return { json: [project(314, 'platform/payments/api')] }
      if (c.url.endsWith('/repository/commits/main')) return { json: { id: 'abc' } }
      if (c.url.includes('/archive.tar.gz')) return { bytes: new Uint8Array([1]) }
      return undefined
    })
    expect(await host(ok).probe()).toMatchObject({ version: '19.4.1-ee', read: true, write: false, webhooks: false, tokenExpiresAt: '2027-03-01' })

    const refused = fake((c) => {
      if (c.url.endsWith('/version')) return { json: { version: '19.4.1' } }
      if (c.url.includes('/projects?')) return { json: [project(314, 'platform/payments/api')] }
      if (c.url.endsWith('/repository/commits/main')) return { json: { id: 'abc' } }
      if (c.url.includes('/archive.tar.gz')) return { status: 403, json: { message: '403 Forbidden' } }
      return undefined
    })
    const r = await host(refused).probe()
    expect(r.read).toBe(false)
    expect(r.tokenExpiresAt).toBeNull()
    expect(r.missing.join('\n')).toMatch(/read_repository/)
  })
})

describe('archive queue', () => {
  function clock() {
    let t = 0
    const sleeps: number[] = []
    return { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms }, sleeps, advance: (ms: number) => { t += ms } }
  }

  it('makes the sixth download in a minute wait', async () => {
    const c = clock()
    const q = createArchiveQueue(5, c)
    const started: number[] = []
    await Promise.all([1, 2, 3, 4, 5, 6].map((n) => q.run(`k${n}`, async () => { started.push(c.now()) })))
    expect(started).toEqual([0, 0, 0, 0, 0, 60_000])
    expect(c.sleeps).toEqual([60_000])
  })

  it('shares one download between two requests for the same commit', async () => {
    const q = createArchiveQueue(5, clock())
    let downloads = 0
    const fn = async () => { downloads++; await Promise.resolve(); return new Uint8Array([downloads]) }
    const [a, b] = await Promise.all([q.run('314@abc', fn), q.run('314@abc', fn)])
    expect(downloads).toBe(1)
    expect(a).toBe(b)
    await q.run('314@abc', fn)
    expect(downloads).toBe(2)
  })

  it('keeps going after a failed download', async () => {
    const q = createArchiveQueue(5, clock())
    await expect(q.run('a', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(await q.run('a', async () => 'ok')).toBe('ok')
  })
})

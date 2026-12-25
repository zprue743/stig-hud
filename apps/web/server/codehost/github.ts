import { createPrivateKey, createSign } from 'node:crypto'
import { encodePath, hostFetch } from './http'
import { commentMark, markedComment, parseGitHubWebhook } from './webhooks'
import { CodeHostError, REPOSITORY_LIST_LIMIT, type ChangeRequest, type CodeHost, type Comparison, type HostCapabilities, type RemoteRepository, type RepoRef } from './types'

/** Either a GitHub App (with the installation to act as) or an access token. */
export interface GitHubCredentials { token?: string; appId?: string; privateKey?: string; installationId?: number; webhookSecret?: string; clientId?: string; clientSecret?: string }
export interface GitHubConfig extends GitHubCredentials { baseUrl: string }

/** github.com has its API on another host; GitHub Enterprise Server has it under /api/v3 on its own. */
export function githubApiUrl(baseUrl: string): string {
  const web = baseUrl.replace(/\/+$/, '')
  return /^https:\/\/(www\.)?github\.com$/i.test(web) ? 'https://api.github.com' : `${web}/api/v3`
}

const b64url = (data: string | Buffer) => Buffer.from(data).toString('base64url')
/** The short-lived JWT a GitHub App signs to ask for an installation token. Accepts PKCS#1 and PKCS#8 keys. */
export function appJwt(appId: string, privateKey: string, now = Date.now()): string {
  const seconds = Math.floor(now / 1000)
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: appId }))
  const signature = createSign('RSA-SHA256').update(`${head}.${body}`).sign(createPrivateKey(privateKey))
  return `${head}.${body}.${b64url(signature)}`
}

interface ApiRepo { id: number; full_name: string; default_branch: string; private: boolean; permissions?: { push?: boolean } }
const toRemote = (r: ApiRepo): RemoteRepository => ({ externalId: String(r.id), fullPath: r.full_name, defaultBranch: r.default_branch, private: r.private })
/** GitHub lists at most this many files in a comparison, on its first page, and does not say when it left some out. */
const COMPARE_FILES_MAX = 300
const STATUS: Record<string, Comparison['files'][number]['status']> = { added: 'added', removed: 'removed', renamed: 'renamed' }
const MAX_PAGES = REPOSITORY_LIST_LIMIT / 100

export function createGitHubHost(config: GitHubConfig, fetchImpl: typeof fetch = fetch): CodeHost {
  const web = config.baseUrl.replace(/\/+$/, '')
  const api = githubApiUrl(web)
  const name = new URL(web).host
  const usesApp = !!(config.appId && config.privateKey)
  if (!usesApp && !config.token) throw new CodeHostError('unauthorized', `The connection to ${name} has no credentials.`)
  const common = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'astra' }

  let cached: { token: string; expires: number } | null = null
  async function token(installationId?: number): Promise<string> {
    if (!usesApp) return config.token!
    const id = installationId ?? config.installationId
    if (!id) throw new CodeHostError('forbidden', `The GitHub App is not installed on an account on ${name} yet.`)
    if (cached && cached.expires - Date.now() > 60_000) return cached.token
    const r = await hostFetch(fetchImpl, `${api}/app/installations/${id}/access_tokens`, { method: 'POST', headers: { ...common, authorization: `Bearer ${appJwt(config.appId!, config.privateKey!)}` } }, name)
    const body = await r.json<{ token: string; expires_at: string }>()
    cached = { token: body.token, expires: Date.parse(body.expires_at) }
    return cached.token
  }
  const send = async (method: 'POST' | 'PATCH', path: string, body: unknown, repo?: RepoRef) =>
    hostFetch(fetchImpl, `${api}${path}`, { method, headers: { ...common, 'content-type': 'application/json', authorization: `Bearer ${await token(repo?.installationId)}` }, body: JSON.stringify(body) }, name)
  const post = (path: string, body: unknown, repo?: RepoRef) => send('POST', path, body, repo)
  /** A refused write almost always means the App or token was set up for reading only. */
  const writing = async <T>(what: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof CodeHostError && (e.code === 'forbidden' || e.code === 'not_found')) {
        throw new CodeHostError('forbidden', `${name} refused ${what}. Opening pull requests needs the repository permissions "Contents: Read and write" and "Pull requests: Read and write".`)
      }
      throw e
    }
  }
  interface ApiPull { number: number; html_url: string; state: string; draft?: boolean; merged?: boolean; merged_at?: string | null }
  const toChange = (p: ApiPull): ChangeRequest => ({ number: p.number, url: p.html_url, state: p.merged || p.merged_at ? 'merged' : p.state === 'closed' ? 'closed' : 'open', draft: !!p.draft })
  const get = async (path: string, repo?: RepoRef) => hostFetch(fetchImpl, `${api}${path}`, { headers: { ...common, authorization: `Bearer ${await token(repo?.installationId)}` } }, name)

  const host: CodeHost = {
    kind: 'github',

    async listRepositories(query) {
      const out: RemoteRepository[] = []
      for (let page = 1; page <= MAX_PAGES; page++) {
        const r = await get(usesApp ? `/installation/repositories?per_page=100&page=${page}` : `/user/repos?per_page=100&page=${page}&sort=full_name`)
        const body = await r.json<ApiRepo[] | { repositories: ApiRepo[] }>()
        const batch = Array.isArray(body) ? body : body.repositories
        out.push(...batch.map(toRemote))
        if (batch.length < 100) break
      }
      const q = query?.trim().toLowerCase()
      return q ? out.filter((r) => r.fullPath.toLowerCase().includes(q)) : out
    },

    async resolveRef(repo, ref) {
      try {
        const r = await get(`/repos/${encodePath(repo.fullPath)}/commits/${encodeURIComponent(ref)}`, repo)
        return (await r.json<{ sha: string }>()).sha
      } catch (e) {
        // GitHub answers 422 for a name it does not know, which is not an outage.
        if (e instanceof CodeHostError && /answered 422/.test(e.message)) throw new CodeHostError('not_found', `${name} has no branch, tag or commit "${ref}" in ${repo.fullPath}. Push it first, or name another.`)
        throw e
      }
    },

    async fetchArchive(repo, sha) {
      return (await get(`/repos/${encodePath(repo.fullPath)}/tarball/${encodeURIComponent(sha)}`, repo)).bytes()
    },

    async compare(repo, from, to) {
      const r = await get(`/repos/${encodePath(repo.fullPath)}/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}?per_page=100`, repo)
      const body = await r.json<{ files?: { filename: string; status: string; previous_filename?: string }[]; commits?: { sha: string; commit: { message: string; author: { name?: string; date?: string } | null } }[] }>()
      return {
        files: (body.files ?? []).map((f) => ({ path: f.filename, status: STATUS[f.status] ?? 'modified', ...(f.previous_filename ? { from: f.previous_filename } : {}) })),
        incomplete: (body.files ?? []).length >= COMPARE_FILES_MAX,
        // The comparison does not say which files each commit touched; callers that need it ask per commit.
        commits: (body.commits ?? []).map((c) => ({ sha: c.sha, author: c.commit.author?.name ?? '', date: c.commit.author?.date ?? '', message: c.commit.message, paths: [] })),
      }
    },

    /** One commit on a new branch through the Git Data API, then the pull request. Nothing is pushed to an existing branch. */
    async openChangeRequest(repo, input) {
      const r = `/repos/${encodePath(repo.fullPath)}`
      const base = await (await get(`${r}/git/commits/${encodeURIComponent(input.baseSha)}`, repo)).json<{ tree: { sha: string } }>()
      // An existing file keeps its mode, so an executable script stays executable.
      const modes = new Map<string, string>()
      if (input.files.some((f) => f.existed && f.content !== null)) {
        const tree = await (await get(`${r}/git/trees/${base.tree.sha}?recursive=1`, repo)).json<{ tree?: { path: string; mode: string; type: string }[] }>()
        for (const e of tree.tree ?? []) if (e.type === 'blob') modes.set(e.path, e.mode)
      }
      const entries: { path: string; mode: string; type: 'blob'; sha: string | null }[] = []
      for (const f of input.files) {
        if (f.content === null) {
          entries.push({ path: f.path, mode: '100644', type: 'blob', sha: null })
          continue
        }
        const blob = await writing('saving a file', async () => (await post(`${r}/git/blobs`, { content: f.content, encoding: 'utf-8' }, repo)).json<{ sha: string }>())
        entries.push({ path: f.path, mode: modes.get(f.path) ?? '100644', type: 'blob', sha: blob.sha })
      }
      const tree = await writing('saving the change', async () => (await post(`${r}/git/trees`, { base_tree: base.tree.sha, tree: entries }, repo)).json<{ sha: string }>())
      const commit = await writing('saving the commit', async () => (await post(`${r}/git/commits`, { message: input.title, tree: tree.sha, parents: [input.baseSha] }, repo)).json<{ sha: string }>())
      try {
        await writing('creating the branch', () => post(`${r}/git/refs`, { ref: `refs/heads/${input.branch}`, sha: commit.sha }, repo))
      } catch (e) {
        if (e instanceof CodeHostError && /already exists/i.test(e.message)) throw new CodeHostError('unsupported', `The branch ${input.branch} already exists on ${name}. Delete it there, or discard this fix and draft it again.`)
        throw e
      }
      const pull = await writing('opening the pull request', async () => (await post(`${r}/pulls`, { title: input.title, body: input.body, head: input.branch, base: input.base, draft: input.draft }, repo)).json<ApiPull>())
      if (input.labels.length) {
        // Labels are a convenience; a repository that does not allow them still gets its pull request.
        await post(`${r}/issues/${pull.number}/labels`, { labels: input.labels }, repo).catch(() => undefined)
      }
      return toChange(pull)
    },
    async getChangeRequest(repo, number) {
      return toChange(await (await get(`/repos/${encodePath(repo.fullPath)}/pulls/${number}`, repo)).json<ApiPull>())
    },
    async readFile(repo, sha, filePath) {
      try {
        const f = await (await get(`/repos/${encodePath(repo.fullPath)}/contents/${encodePath(filePath)}?ref=${encodeURIComponent(sha)}`, repo)).json<{ type?: string; encoding?: string; content?: string }>()
        return f.type === 'file' && f.encoding === 'base64' && typeof f.content === 'string' ? Buffer.from(f.content, 'base64').toString('utf8') : null
      } catch (e) {
        if (e instanceof CodeHostError && e.code === 'not_found') return null
        throw e
      }
    },
    async ensureWebhook(repo, url, secret) {
      // A GitHub App receives every installed repository's events at the address in its own settings.
      if (usesApp) return 'exists'
      const r = `/repos/${encodePath(repo.fullPath)}`
      try {
        const hooks = await (await get(`${r}/hooks?per_page=100`, repo)).json<{ config?: { url?: string } }[]>()
        if (hooks.some((h) => h.config?.url === url)) return 'exists'
        await post(`${r}/hooks`, { name: 'web', active: true, events: ['push', 'pull_request'], config: { url, content_type: 'json', secret } }, repo)
        return 'created'
      } catch (e) {
        // Listing or adding hooks needs admin rights on the repository, which a read token does not have.
        if (e instanceof CodeHostError && (e.code === 'forbidden' || e.code === 'not_found' || e.code === 'unauthorized')) return 'manual'
        throw e
      }
    },
    parseWebhook: (headers, body, secrets) => parseGitHubWebhook(headers, body, secrets),
    async upsertComment(repo, number, marker, body) {
      const r = `/repos/${encodePath(repo.fullPath)}`
      const comments = await (await get(`${r}/issues/${number}/comments?per_page=100`, repo)).json<{ id: number; body?: string }[]>()
      const mine = comments.find((c) => c.body?.includes(commentMark(marker)))
      if (mine) await send('PATCH', `${r}/issues/comments/${mine.id}`, { body: markedComment(marker, body) }, repo)
      else await post(`${r}/issues/${number}/comments`, { body: markedComment(marker, body) }, repo)
    },
    async userCanRead() { return false },

    links(repo) {
      const base = `${web}/${encodePath(repo.fullPath)}`
      return {
        file: (path, sha, line) => `${base}/blob/${encodeURIComponent(sha)}/${encodePath(path)}${line ? `#L${line}` : ''}`,
        commit: (sha) => `${base}/commit/${encodeURIComponent(sha)}`,
      }
    },

    async probe(): Promise<HostCapabilities> {
      const missing: string[] = []
      let version: string | null = null
      if (api !== 'https://api.github.com') {
        try {
          const meta = await hostFetch(fetchImpl, `${api}/meta`, { headers: common }, name)
          version = (await meta.json<{ installed_version?: string }>()).installed_version ?? null
        } catch (e) {
          if (e instanceof CodeHostError && e.code === 'unreachable') throw e
        }
      }
      let write = false
      let webhooks = false
      if (usesApp) {
        const r = await hostFetch(fetchImpl, `${api}/app`, { headers: { ...common, authorization: `Bearer ${appJwt(config.appId!, config.privateKey!)}` } }, name)
        const app = await r.json<{ permissions?: Record<string, string>; events?: string[] }>()
        const p = app.permissions ?? {}
        if (!p.contents) missing.push('Repository permission "Contents: Read-only" (or Read and write, for fixes)')
        if (!p.metadata) missing.push('Repository permission "Metadata: Read-only"')
        write = p.contents === 'write' && p.pull_requests === 'write'
        if (!write) missing.push('Fix pull requests need "Contents: Read and write" and "Pull requests: Read and write". Without them ASTRA only reads.')
        webhooks = ['push', 'pull_request'].every((e) => app.events?.includes(e))
        if (!webhooks) missing.push('Webhook events "Push" and "Pull request"; without them ASTRA checks branches on a schedule')
        if (!config.installationId) missing.push('The App is not installed on an account or organization yet')
      }
      let read = false
      if (!usesApp || config.installationId) {
        try {
          await host.listRepositories()
          read = true
          if (!usesApp) {
            // A token says nothing about itself; what it may do shows on the repositories it can see.
            const seen = await (await get('/user/repos?per_page=100&page=1&sort=full_name')).json<ApiRepo[]>()
            write = seen.length > 0 && seen.every((r) => r.permissions?.push === true)
          }
        } catch (e) {
          if (!(e instanceof CodeHostError) || e.code === 'unreachable') throw e
          // No API where the address points: say what the address should be, since "not found" alone reads like a missing repository.
          missing.unshift(e.code === 'not_found'
            ? `${name} has no GitHub API at ${api}. Check the Address: it is the server's own address (leave it empty for github.com), not a link to a repository or an account.`
            : e.message)
        }
      }
      if (!usesApp && read && !write) missing.push('This token cannot open fix pull requests: it needs "Contents: Read and write" and "Pull requests: Read and write" on the repositories. Without them ASTRA only reads.')
      if (!usesApp && read) missing.push('Webhooks need the GitHub App; with a token ASTRA checks branches on a schedule')
      return { version, read, write, webhooks, missing }
    },
  }
  return host
}

/** The GitHub App ASTRA asks an admin to create (manifest flow). The same manifest works on GitHub Enterprise Server. */
export function githubManifest(input: { name: string; appUrl: string; state: string; allowFixes?: boolean }) {
  const app = input.appUrl.replace(/\/+$/, '')
  return {
    name: input.name,
    url: app,
    redirect_url: `${app}/api/admin/code-hosts/github-callback`,
    setup_url: `${app}/api/admin/code-hosts/github-installed`,
    setup_on_update: false,
    public: false,
    // Read-only unless the admin asked for fix pull requests, which need to create a branch and open the request.
    // Reading pull requests is what lets the App be told about them; commenting on one needs the write form.
    default_permissions: input.allowFixes ? { contents: 'write', pull_requests: 'write', metadata: 'read' } : { contents: 'read', pull_requests: 'read', metadata: 'read' },
    // Deliveries from every App go to one address; the signature says which connection they belong to.
    hook_attributes: { url: `${app}/webhooks/host/github-app`, active: true },
    default_events: ['push', 'pull_request'],
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
/** A page that posts the manifest to the host, which then walks the admin through creating the App. */
export function githubManifestPage(input: { baseUrl: string; name: string; appUrl: string; state: string; allowFixes?: boolean }): string {
  const action = `${input.baseUrl.replace(/\/+$/, '')}/settings/apps/new?state=${encodeURIComponent(input.state)}`
  const manifest = JSON.stringify(githubManifest(input))
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Create the GitHub App</title></head><body>
<form id="f" method="post" action="${escapeHtml(action)}"><input type="hidden" name="manifest" value="${escapeHtml(manifest)}">
<p>Continue to ${escapeHtml(new URL(input.baseUrl).host)} to create the GitHub App for ASTRA.</p><button type="submit">Continue</button></form>
<script>document.getElementById('f').submit()</script></body></html>`
}

/** Exchanges the code the host sends back for the new App's credentials. */
export async function convertManifest(baseUrl: string, code: string, fetchImpl: typeof fetch = fetch) {
  const web = baseUrl.replace(/\/+$/, '')
  const r = await hostFetch(fetchImpl, `${githubApiUrl(web)}/app-manifests/${encodeURIComponent(code)}/conversions`, { method: 'POST', headers: { accept: 'application/vnd.github+json', 'user-agent': 'astra' } }, new URL(web).host)
  const app = await r.json<{ id: number; pem: string; webhook_secret: string | null; client_id: string; client_secret: string; html_url: string }>()
  return { appId: String(app.id), privateKey: app.pem, webhookSecret: app.webhook_secret ?? '', clientId: app.client_id, clientSecret: app.client_secret, installUrl: `${app.html_url}/installations/new` }
}

/** True when the installation belongs to this App. */
export async function ownsInstallation(config: GitHubConfig, installationId: number, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const web = config.baseUrl.replace(/\/+$/, '')
  try {
    await hostFetch(fetchImpl, `${githubApiUrl(web)}/app/installations/${installationId}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'astra', authorization: `Bearer ${appJwt(config.appId!, config.privateKey!)}` } }, new URL(web).host)
    return true
  } catch {
    return false
  }
}

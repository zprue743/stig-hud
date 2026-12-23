import { createPrivateKey, createSign } from 'node:crypto'
import { encodePath, hostFetch } from './http'
import { CodeHostError, type CodeHost, type Comparison, type HostCapabilities, type RemoteRepository, type RepoRef } from './types'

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

interface ApiRepo { id: number; full_name: string; default_branch: string; private: boolean }
const toRemote = (r: ApiRepo): RemoteRepository => ({ externalId: String(r.id), fullPath: r.full_name, defaultBranch: r.default_branch, private: r.private })
const STATUS: Record<string, Comparison['files'][number]['status']> = { added: 'added', removed: 'removed', renamed: 'renamed' }
const MAX_PAGES = 10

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
  const get = async (path: string, repo?: RepoRef) => hostFetch(fetchImpl, `${api}${path}`, { headers: { ...common, authorization: `Bearer ${await token(repo?.installationId)}` } }, name)
  const later = (what: string) => new CodeHostError('unsupported', `${what} is not available in this version.`)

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
      const r = await get(`/repos/${encodePath(repo.fullPath)}/commits/${encodeURIComponent(ref)}`, repo)
      return (await r.json<{ sha: string }>()).sha
    },

    async fetchArchive(repo, sha) {
      return (await get(`/repos/${encodePath(repo.fullPath)}/tarball/${encodeURIComponent(sha)}`, repo)).bytes()
    },

    async compare(repo, from, to) {
      const r = await get(`/repos/${encodePath(repo.fullPath)}/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}?per_page=100`, repo)
      const body = await r.json<{ files?: { filename: string; status: string }[]; commits?: { sha: string; commit: { message: string; author: { name?: string; date?: string } | null } }[] }>()
      return {
        files: (body.files ?? []).map((f) => ({ path: f.filename, status: STATUS[f.status] ?? 'modified' })),
        // The comparison does not say which files each commit touched; callers that need it ask per commit.
        commits: (body.commits ?? []).map((c) => ({ sha: c.sha, author: c.commit.author?.name ?? '', date: c.commit.author?.date ?? '', message: c.commit.message, paths: [] })),
      }
    },

    async openChangeRequest() { throw later('Opening pull requests') },
    async getChangeRequest() { throw later('Reading pull requests') },
    async ensureWebhook() { return 'manual' },
    parseWebhook() { return null },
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
        if (!write) missing.push('For fix pull requests: "Contents: Read and write" and "Pull requests: Read and write"')
        webhooks = ['push', 'pull_request'].every((e) => app.events?.includes(e))
        if (!webhooks) missing.push('Webhook events "Push" and "Pull request"; without them ASTRA checks branches on a schedule')
        if (!config.installationId) missing.push('The App is not installed on an account or organization yet')
      }
      let read = false
      if (!usesApp || config.installationId) {
        try {
          await host.listRepositories()
          read = true
        } catch (e) {
          if (!(e instanceof CodeHostError) || e.code === 'unreachable') throw e
          missing.unshift(e.message)
        }
      }
      if (!usesApp && read) missing.push('A token connection reads code only; fix pull requests and webhooks need the GitHub App')
      return { version, read, write, webhooks, missing }
    },
  }
  return host
}

/** The GitHub App ASTRA asks an admin to create (manifest flow). The same manifest works on GitHub Enterprise Server. */
export function githubManifest(input: { name: string; appUrl: string; state: string }) {
  const app = input.appUrl.replace(/\/+$/, '')
  return {
    name: input.name,
    url: app,
    hook_attributes: { url: `${app}/api/webhooks/code-host`, active: true },
    redirect_url: `${app}/api/admin/code-hosts/github-callback`,
    setup_url: `${app}/api/admin/code-hosts/github-installed`,
    setup_on_update: false,
    public: false,
    default_permissions: { contents: 'write', pull_requests: 'write', metadata: 'read' },
    default_events: ['push', 'pull_request'],
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
/** A page that posts the manifest to the host, which then walks the admin through creating the App. */
export function githubManifestPage(input: { baseUrl: string; name: string; appUrl: string; state: string }): string {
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

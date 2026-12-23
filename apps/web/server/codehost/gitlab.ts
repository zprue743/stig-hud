import { encodePath, hostFetch, type HostResponse } from './http'
import { archiveQueueFor, type ArchiveQueue } from './queue'
import { CodeHostError, type CodeHost, type Comparison, type HostCapabilities, type RemoteRepository, type RepoRef } from './types'

export interface GitLabCredentials { token?: string }
export interface GitLabConfig extends GitLabCredentials { baseUrl: string; fetch?: typeof fetch; queue?: ArchiveQueue; sleep?: (ms: number) => Promise<void> }

interface ApiProject { id: number; path_with_namespace: string; default_branch?: string | null; visibility?: string }
interface ApiDiff { new_path: string; old_path: string; new_file: boolean; deleted_file: boolean; renamed_file: boolean }
interface ApiCommit { id: string; author_name?: string; committed_date?: string; created_at?: string; message?: string; title?: string }

const MAX_PAGES = 10
/** GitLab.com allows about five archive downloads a minute per user; self-managed instances default to the same. */
const ARCHIVES_PER_MINUTE = 5
const MAX_RETRY_WAIT_MS = 60_000

/** GitLab, hosted or self-managed, with a project, group or personal access token. The base URL may carry a path prefix. */
export function createGitLabHost(config: GitLabConfig): CodeHost {
  const web = config.baseUrl.replace(/\/+$/, '')
  const api = `${web}/api/v4`
  const name = new URL(web).host
  const fetchImpl = config.fetch ?? fetch
  const sleep = config.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const queue = config.queue ?? archiveQueueFor(web, ARCHIVES_PER_MINUTE)
  if (!config.token) throw new CodeHostError('unauthorized', `The connection to ${name} has no access token.`)
  const headers = { 'PRIVATE-TOKEN': config.token, accept: 'application/json', 'user-agent': 'astra' }

  /** One retry after the wait the host asks for; a second refusal is reported. */
  async function get(path: string): Promise<HostResponse> {
    try {
      return await hostFetch(fetchImpl, `${api}${path}`, { headers }, name)
    } catch (e) {
      if (!(e instanceof CodeHostError) || e.code !== 'rate_limited' || e.retryAfterSeconds === undefined) throw e
      await sleep(Math.min(e.retryAfterSeconds * 1000, MAX_RETRY_WAIT_MS))
      return hostFetch(fetchImpl, `${api}${path}`, { headers }, name)
    }
  }
  /** The project by its numeric ID when known, otherwise by its encoded path. */
  const project = (repo: RepoRef) => `/projects/${repo.externalId ? encodeURIComponent(repo.externalId) : encodeURIComponent(repo.fullPath)}`
  const toRemote = (p: ApiProject): RemoteRepository => ({ externalId: String(p.id), fullPath: p.path_with_namespace, defaultBranch: p.default_branch || 'main', private: p.visibility !== 'public' })
  const later = (what: string) => new CodeHostError('unsupported', `${what} is not available in this version.`)

  async function list(query?: string, pages = MAX_PAGES): Promise<RemoteRepository[]> {
    const out: RemoteRepository[] = []
    let page = '1'
    for (let i = 0; i < pages && page; i++) {
      const q = query?.trim() ? `&search=${encodeURIComponent(query.trim())}&search_namespaces=true` : ''
      const r = await get(`/projects?membership=true&simple=true&archived=false&order_by=path&sort=asc&per_page=100&page=${page}${q}`)
      out.push(...(await r.json<ApiProject[]>()).map(toRemote))
      page = r.headers.get('x-next-page') ?? ''
    }
    return out
  }

  return {
    kind: 'gitlab',
    listRepositories: (query) => list(query),

    async resolveRef(repo, ref) {
      return (await (await get(`${project(repo)}/repository/commits/${encodeURIComponent(ref)}`)).json<ApiCommit>()).id
    },

    fetchArchive(repo, sha) {
      const path = `${project(repo)}/repository/archive.tar.gz?sha=${encodeURIComponent(sha)}&include_lfs_blobs=false`
      return queue.run(`${repo.externalId || repo.fullPath}@${sha}`, async () => (await get(path)).bytes())
    },

    async compare(repo, from, to): Promise<Comparison> {
      const r = await get(`${project(repo)}/repository/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
      const body = await r.json<{ diffs?: ApiDiff[]; commits?: ApiCommit[] }>()
      return {
        files: (body.diffs ?? []).map((d) => ({ path: d.new_path, status: d.new_file ? 'added' : d.deleted_file ? 'removed' : d.renamed_file ? 'renamed' : 'modified' })),
        commits: (body.commits ?? []).map((c) => ({ sha: c.id, author: c.author_name ?? '', date: c.committed_date ?? c.created_at ?? '', message: c.message ?? c.title ?? '', paths: [] })),
      }
    },

    async openChangeRequest() { throw later('Opening merge requests') },
    async getChangeRequest() { throw later('Reading merge requests') },
    async ensureWebhook() { return 'manual' },
    parseWebhook() { return null },
    async userCanRead() { return false },

    links(repo) {
      const base = `${web}/${encodePath(repo.fullPath)}/-`
      return {
        file: (path, sha, line) => `${base}/blob/${encodeURIComponent(sha)}/${encodePath(path)}${line ? `#L${line}` : ''}`,
        commit: (sha) => `${base}/commit/${encodeURIComponent(sha)}`,
      }
    },

    async probe(): Promise<HostCapabilities> {
      const missing: string[] = []
      const refused = (e: unknown, what: string) => {
        if (!(e instanceof CodeHostError) || e.code === 'unreachable') throw e
        missing.push(`${what}: ${e.message}`)
      }
      let version: string | null = null
      try {
        version = (await (await get('/version')).json<{ version?: string }>()).version ?? null
      } catch (e) {
        refused(e, 'Reading the instance version')
      }
      let tokenExpiresAt: string | null = null
      try {
        tokenExpiresAt = (await (await get('/personal_access_tokens/self')).json<{ expires_at?: string | null }>()).expires_at ?? null
      } catch (e) {
        // Older instances and some token kinds do not offer this; the expiry is then simply unknown.
        if (!(e instanceof CodeHostError) || e.code === 'unreachable') throw e
      }
      let read = false
      try {
        const projects = await list(undefined, 1)
        read = true
        const first = projects[0]
        if (!first) missing.push('The token can see no projects. Give it access to a group or project with at least the Reporter role.')
        if (first) {
          const repo: RepoRef = { codeHostId: '', externalId: first.externalId, fullPath: first.fullPath }
          try {
            const sha = await (await get(`${project(repo)}/repository/commits/${encodeURIComponent(first.defaultBranch)}`)).json<ApiCommit>()
            // Only the answer matters here, so the archive itself is not downloaded.
            await (await get(`${project(repo)}/repository/archive.tar.gz?sha=${encodeURIComponent(sha.id)}&include_lfs_blobs=false`)).cancel()
          } catch (e) {
            if (e instanceof CodeHostError && e.code === 'not_found') {
              // An empty project has no commits; that says nothing about the token.
            } else {
              refused(e, `Downloading an archive of ${first.fullPath}`)
              read = false
              missing.push('Reading code needs the read_api and read_repository scopes with at least the Reporter role.')
            }
          }
        }
      } catch (e) {
        refused(e, 'Listing projects')
      }
      if (read) missing.push('Merge requests and webhooks for GitLab arrive in a later version; until then ASTRA checks branches on a schedule.')
      return { version, read, write: false, webhooks: false, missing, tokenExpiresAt }
    },
  }
}

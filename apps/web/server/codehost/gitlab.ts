import { encodePath, hostFetch, type HostResponse } from './http'
import { archiveQueueFor, type ArchiveQueue } from './queue'
import { commentMark, markedComment, parseGitLabWebhook } from './webhooks'
import { CodeHostError, REPOSITORY_LIST_LIMIT, type ChangeRequest, type CodeHost, type Comparison, type HostCapabilities, type RemoteRepository, type RepoRef } from './types'

export interface GitLabCredentials { token?: string }
export interface GitLabConfig extends GitLabCredentials { baseUrl: string; fetch?: typeof fetch; queue?: ArchiveQueue; sleep?: (ms: number) => Promise<void> }

interface ApiProject { id: number; path_with_namespace: string; default_branch?: string | null; visibility?: string }
interface ApiDiff { new_path: string; old_path: string; new_file: boolean; deleted_file: boolean; renamed_file: boolean }
interface ApiCommit { id: string; author_name?: string; committed_date?: string; created_at?: string; message?: string; title?: string }

/** GitLab's default limit on the files of one comparison. Servers from before `compare_timeout` covered it do not say when they stopped there. */
const COMPARE_FILES_MAX = 1000
const MAX_PAGES = REPOSITORY_LIST_LIMIT / 100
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
  const send = (method: 'POST' | 'PUT', path: string, body: unknown) => hostFetch(fetchImpl, `${api}${path}`, { method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }, name)
  const post = (path: string, body: unknown) => send('POST', path, body)
  const writing = async <T>(what: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof CodeHostError && (e.code === 'forbidden' || e.code === 'unauthorized')) {
        throw new CodeHostError('forbidden', `${name} refused ${what}. Opening merge requests needs a token with the api scope and at least the Developer role on the project.`)
      }
      throw e
    }
  }
  interface ApiMergeRequest { iid: number; web_url: string; state: string; draft?: boolean; work_in_progress?: boolean }
  const toChange = (m: ApiMergeRequest): ChangeRequest => ({ number: m.iid, url: m.web_url, state: m.state === 'merged' ? 'merged' : m.state === 'closed' ? 'closed' : 'open', draft: !!(m.draft ?? m.work_in_progress) })
  /** The project by its numeric ID when known, otherwise by its encoded path. */
  const project = (repo: RepoRef) => `/projects/${repo.externalId ? encodeURIComponent(repo.externalId) : encodeURIComponent(repo.fullPath)}`
  const toRemote = (p: ApiProject): RemoteRepository => ({ externalId: String(p.id), fullPath: p.path_with_namespace, defaultBranch: p.default_branch || 'main', private: p.visibility !== 'public' })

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
      const body = await r.json<{ diffs?: ApiDiff[]; commits?: ApiCommit[]; compare_timeout?: boolean }>()
      return {
        files: (body.diffs ?? []).map((d) => ({ path: d.new_path, status: d.new_file ? 'added' : d.deleted_file ? 'removed' : d.renamed_file ? 'renamed' : 'modified', ...(d.renamed_file ? { from: d.old_path } : {}) })),
        incomplete: body.compare_timeout === true || (body.diffs ?? []).length >= COMPARE_FILES_MAX,
        commits: (body.commits ?? []).map((c) => ({ sha: c.id, author: c.author_name ?? '', date: c.committed_date ?? c.created_at ?? '', message: c.message ?? c.title ?? '', paths: [] })),
      }
    },

    /** One commit on a new branch through the commits API, then the merge request. */
    async openChangeRequest(repo, input) {
      const actions = input.files.map((f) => (f.content === null
        ? { action: 'delete', file_path: f.path }
        : { action: f.existed ? 'update' : 'create', file_path: f.path, content: f.content }))
      try {
        await writing('saving the change', () => post(`${project(repo)}/repository/commits`, { branch: input.branch, start_sha: input.baseSha, commit_message: input.title, actions }))
      } catch (e) {
        if (e instanceof CodeHostError && /already exists/i.test(e.message)) throw new CodeHostError('unsupported', `The branch ${input.branch} already exists on ${name}. Delete it there, or discard this fix and draft it again.`)
        throw e
      }
      const created = await writing('opening the merge request', async () => (await post(`${project(repo)}/merge_requests`, {
        source_branch: input.branch, target_branch: input.base, title: input.draft ? `Draft: ${input.title}` : input.title, description: input.body,
        labels: input.labels.join(','), remove_source_branch: true,
      })).json<ApiMergeRequest>())
      return toChange(created)
    },
    async getChangeRequest(repo, number) {
      return toChange(await (await get(`${project(repo)}/merge_requests/${number}`)).json<ApiMergeRequest>())
    },
    async readFile(repo, sha, filePath) {
      try {
        const f = await (await get(`${project(repo)}/repository/files/${encodeURIComponent(filePath)}?ref=${encodeURIComponent(sha)}`)).json<{ encoding?: string; content?: string }>()
        return typeof f.content === 'string' ? Buffer.from(f.content, f.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8') : null
      } catch (e) {
        if (e instanceof CodeHostError && e.code === 'not_found') return null
        throw e
      }
    },
    async ensureWebhook(repo, url, secret) {
      try {
        const hooks = await (await get(`${project(repo)}/hooks?per_page=100`)).json<{ url?: string }[]>()
        if (hooks.some((h) => h.url === url)) return 'exists'
        await post(`${project(repo)}/hooks`, { url, token: secret, push_events: true, merge_requests_events: true, enable_ssl_verification: true })
        return 'created'
      } catch (e) {
        // Project webhooks need the Maintainer role; a token for reading code usually has less.
        if (e instanceof CodeHostError && (e.code === 'forbidden' || e.code === 'not_found' || e.code === 'unauthorized')) return 'manual'
        throw e
      }
    },
    parseWebhook: (headers, body, secrets, now) => parseGitLabWebhook(headers, body, secrets, now),
    async upsertComment(repo, number, marker, body) {
      const notes = `${project(repo)}/merge_requests/${number}/notes`
      const all = await (await get(`${notes}?per_page=100&sort=desc`)).json<{ id: number; body?: string }[]>()
      const mine = all.find((n) => n.body?.includes(commentMark(marker)))
      if (mine) await send('PUT', `${notes}/${mine.id}`, { body: markedComment(marker, body) })
      else await post(notes, { body: markedComment(marker, body) })
    },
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
      let scopes: string[] | null = null
      try {
        const self = await (await get('/personal_access_tokens/self')).json<{ expires_at?: string | null; scopes?: string[] }>()
        tokenExpiresAt = self.expires_at ?? null
        scopes = self.scopes ?? null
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
      const write = read && !!scopes?.includes('api')
      if (read && !write) missing.push(scopes ? 'Fix merge requests need a token with the api scope and at least the Developer role. Without them ASTRA only reads.' : 'ASTRA could not see this token\'s scopes, so it does not know whether it may open merge requests. They need the api scope and at least the Developer role.')
      return { version, read, write, webhooks: false, missing, tokenExpiresAt }
    },
  }
}

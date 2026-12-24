import { open, seal } from '@astra/ai'
import { eq, isNotNull } from 'drizzle-orm'
import { hostFromRow, hostDeps, type CodeHostKind, type HostCapabilities } from '../codehost'
import { ownsInstallation, type GitHubCredentials } from '../codehost/github'
import type { Db } from '../db/client'
import { codeHosts, repositories, teams } from '../db/schema'
import { appSecret } from '../utils/config'
import { ConflictError, NotFoundError, ProviderRuleError } from '../utils/errors'

type Row = typeof codeHosts.$inferSelect
export const KINDS = ['github', 'gitlab'] as const
/** Admins are warned this many days before a token expires. */
export const EXPIRY_WARNING_DAYS = 14

export interface CodeHostView {
  id: string; kind: CodeHostKind; name: string; baseUrl: string; authKind: string; hasCredentials: boolean
  tokenExpiresAt: Date | null; expiresSoon: boolean; expired: boolean; webhookMode: string
  capabilities: Partial<HostCapabilities>; lastTestedAt: Date | null; repositoryCount: number
  /** What is connected through it, by path. */
  repositories: ConnectedRepository[]
}
export interface ConnectedRepository { id: string; fullPath: string; team: string }
/** The only shape of a connection that leaves the server: no credentials. */
function view(row: Row, connected: ConnectedRepository[], now = new Date()): CodeHostView {
  const left = row.tokenExpiresAt ? row.tokenExpiresAt.getTime() - now.getTime() : null
  return {
    id: row.id, kind: row.kind as CodeHostKind, name: row.name, baseUrl: row.baseUrl, authKind: row.authKind, hasCredentials: !!row.credentialsCiphertext,
    tokenExpiresAt: row.tokenExpiresAt, expiresSoon: left !== null && left < EXPIRY_WARNING_DAYS * 86_400_000, expired: left !== null && left <= 0,
    webhookMode: row.webhookMode, capabilities: row.capabilities as Partial<HostCapabilities>, lastTestedAt: row.lastTestedAt, repositoryCount: connected.length, repositories: connected,
  }
}

async function rowOf(db: Db, id: string): Promise<Row> {
  const [row] = await db.select().from(codeHosts).where(eq(codeHosts.id, id))
  if (!row) throw new NotFoundError()
  return row
}
async function connected(db: Db): Promise<Map<string, ConnectedRepository[]>> {
  const rows = await db.select({ hostId: repositories.codeHostId, id: repositories.id, fullPath: repositories.fullPath, team: teams.name })
    .from(repositories).innerJoin(teams, eq(teams.id, repositories.teamId)).where(isNotNull(repositories.codeHostId)).orderBy(repositories.fullPath)
  const by = new Map<string, ConnectedRepository[]>()
  for (const { hostId, ...r } of rows) by.set(hostId!, [...(by.get(hostId!) ?? []), r])
  return by
}
export async function listCodeHosts(db: Db): Promise<CodeHostView[]> {
  const by = await connected(db)
  return (await db.select().from(codeHosts).orderBy(codeHosts.createdAt)).map((r) => view(r, by.get(r.id) ?? []))
}
export async function getCodeHost(db: Db, id: string): Promise<CodeHostView> {
  return view(await rowOf(db, id), (await connected(db)).get(id) ?? [])
}

/**
 * The address of the server itself. GitHub and GitHub Enterprise Server are always served from the top of
 * their host, so anything after it (a pasted repository or account link) is dropped; a self-managed GitLab
 * can live under a path, so that one is kept.
 */
export function cleanBaseUrl(input: string, kind?: CodeHostKind): string {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new ProviderRuleError(`"${input}" is not a URL. Use the address people open in a browser, such as https://gitlab.example.mil.`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ProviderRuleError('The address must start with https:// or http://.')
  if (kind === 'github') return url.origin
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

const sealed = (credentials: Record<string, unknown>) => seal(JSON.stringify(credentials), appSecret())
const expiry = (c: HostCapabilities) => (c.tokenExpiresAt ? new Date(c.tokenExpiresAt) : null)
function mustRead(c: HostCapabilities, name: string): void {
  if (!c.read) throw new ProviderRuleError(`The connection "${name}" cannot read code with these credentials, so it was not saved. ${c.missing.join('; ')}`)
}

/** Probes an unsaved row. Kept apart so nothing is written until reading is known to work. */
async function probe(row: Row): Promise<HostCapabilities> {
  return hostFromRow(row).probe()
}

/** Adds a connection that authenticates with an access token. It is tested first and saved only if it can read. */
export async function addTokenHost(db: Db, input: { kind: CodeHostKind; name: string; baseUrl: string; token: string }): Promise<CodeHostView> {
  const baseUrl = cleanBaseUrl(input.baseUrl, input.kind)
  const draft = { kind: input.kind, name: input.name.trim(), baseUrl, authKind: 'token', credentialsCiphertext: sealed({ token: input.token.trim() }) }
  const capabilities = await probe(draft as Row)
  mustRead(capabilities, draft.name)
  const [row] = await db.insert(codeHosts).values({ ...draft, capabilities, tokenExpiresAt: expiry(capabilities), lastTestedAt: new Date() }).returning()
  return view(row!, [])
}

/** Adds a GitHub App connection created by the manifest flow. It has no installation yet, so it is saved untested. */
export async function addAppHost(db: Db, input: { name: string; baseUrl: string; credentials: Record<string, unknown> }): Promise<CodeHostView> {
  const [row] = await db.insert(codeHosts).values({ kind: 'github', name: input.name.trim(), baseUrl: cleanBaseUrl(input.baseUrl, 'github'), authKind: 'app', credentialsCiphertext: sealed(input.credentials), webhookMode: 'webhook' }).returning()
  return view(row!, [])
}

export async function updateCodeHost(db: Db, id: string, patch: { name?: string; token?: string }): Promise<{ host: CodeHostView; credentialsChanged: boolean }> {
  const row = await rowOf(db, id)
  const name = patch.name?.trim() || row.name
  if (!patch.token) {
    await db.update(codeHosts).set({ name }).where(eq(codeHosts.id, id))
    return { host: await getCodeHost(db, id), credentialsChanged: false }
  }
  if (row.authKind !== 'token') throw new ProviderRuleError('This connection uses a GitHub App, not a token. Add a new connection to change its credentials.')
  const credentialsCiphertext = sealed({ token: patch.token.trim() })
  const capabilities = await probe({ ...row, credentialsCiphertext })
  mustRead(capabilities, name)
  await db.update(codeHosts).set({ name, credentialsCiphertext, capabilities, tokenExpiresAt: expiry(capabilities), lastTestedAt: new Date() }).where(eq(codeHosts.id, id))
  return { host: await getCodeHost(db, id), credentialsChanged: true }
}

/** Makes each call ASTRA needs and stores what the host answered. */
export async function testCodeHost(db: Db, id: string): Promise<CodeHostView> {
  const row = await rowOf(db, id)
  let capabilities: HostCapabilities
  try {
    capabilities = await probe(row)
  } catch (e) {
    capabilities = { version: null, read: false, write: false, webhooks: false, missing: [(e as Error).message] }
  }
  await db.update(codeHosts).set({ capabilities, lastTestedAt: new Date(), ...(capabilities.tokenExpiresAt !== undefined ? { tokenExpiresAt: expiry(capabilities) } : {}) }).where(eq(codeHosts.id, id))
  return getCodeHost(db, id)
}

export async function removeCodeHost(db: Db, id: string): Promise<CodeHostView> {
  const host = await getCodeHost(db, id)
  if (host.repositoryCount > 0) throw new ConflictError(`${host.repositoryCount} ${host.repositoryCount === 1 ? 'repository is' : 'repositories are'} connected through ${host.name}. Remove or move them first.`)
  await db.delete(codeHosts).where(eq(codeHosts.id, id))
  return host
}

/** What the connection can reach, with whether each is already connected to a team. */
export async function reachableRepositories(db: Db, id: string, query?: string) {
  const row = await rowOf(db, id)
  const remote = await hostFromRow(row).listRepositories(query)
  const have = new Set((await db.select({ fullPath: repositories.fullPath }).from(repositories).where(eq(repositories.codeHostId, id))).map((r) => r.fullPath))
  return remote.map((r) => ({ ...r, connected: have.has(r.fullPath) }))
}

/** Confirms the repository exists on the connection and returns how the host names it. */
export async function findRemote(db: Db, id: string, fullPath: string) {
  const wanted = fullPath.trim().replace(/^\/+|\/+$/g, '')
  const row = await rowOf(db, id)
  const match = (await hostFromRow(row).listRepositories(wanted)).find((r) => r.fullPath.toLowerCase() === wanted.toLowerCase())
  if (!match) throw new NotFoundError(`${row.name} has no repository "${wanted}" that this connection can read.`)
  return match
}

/**
 * Called when a GitHub App has been installed: finds the App connection the installation belongs to,
 * records it and tests the connection. Returns null when no connection owns it.
 */
export async function claimInstallation(db: Db, installationId: number): Promise<CodeHostView | null> {
  for (const row of await db.select().from(codeHosts).where(eq(codeHosts.authKind, 'app'))) {
    if (!row.credentialsCiphertext) continue
    const credentials = JSON.parse(open(row.credentialsCiphertext, appSecret())) as GitHubCredentials
    if (!(await ownsInstallation({ baseUrl: row.baseUrl, ...credentials }, installationId, hostDeps().fetchImpl))) continue
    await db.update(codeHosts).set({ credentialsCiphertext: sealed({ ...credentials, installationId }) }).where(eq(codeHosts.id, row.id))
    return testCodeHost(db, row.id)
  }
  return null
}

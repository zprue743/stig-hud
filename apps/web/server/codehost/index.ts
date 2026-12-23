import { open } from '@astra/ai'
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { codeHosts } from '../db/schema'
import { appSecret } from '../utils/config'
import { NotFoundError } from '../utils/errors'
import { createGitHubHost, type GitHubCredentials } from './github'
import { createGitLabHost, type GitLabCredentials } from './gitlab'

export * from './types'
import { CodeHostError, type CodeHost } from './types'

export interface HostDeps { fetchImpl?: typeof fetch }
let deps: HostDeps = {}
/** A seam for tests: the fetch every host created by `codeHostFor` uses. */
export function setCodeHostDeps(next: HostDeps): void { deps = next }
export const hostDeps = (): HostDeps => deps

type Row = typeof codeHosts.$inferSelect
export function hostFromRow(row: Row): CodeHost {
  const credentials: unknown = row.credentialsCiphertext ? JSON.parse(open(row.credentialsCiphertext, appSecret())) : {}
  if (row.kind === 'github') return createGitHubHost({ baseUrl: row.baseUrl, ...(credentials as GitHubCredentials) }, deps.fetchImpl)
  if (row.kind === 'gitlab') return createGitLabHost({ baseUrl: row.baseUrl, ...(credentials as GitLabCredentials), fetch: deps.fetchImpl })
  throw new CodeHostError('unsupported', `Connections of kind "${row.kind}" are not supported by this version.`)
}

/** The host behind a stored connection, with its credentials opened. */
export async function codeHostFor(db: Db, codeHostId: string): Promise<CodeHost> {
  const [row] = await db.select().from(codeHosts).where(eq(codeHosts.id, codeHostId))
  if (!row) throw new NotFoundError()
  return hostFromRow(row)
}

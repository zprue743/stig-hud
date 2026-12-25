/**
 * The one interface the rest of ASTRA uses to reach a code host (spec 11A.2).
 * Nothing outside this directory names a vendor or one of its API paths.
 */
import type { Delivery, WebhookSecrets } from './webhooks'

export type CodeHostKind = 'github' | 'gitlab'
export interface RepoRef { codeHostId: string; externalId: string; fullPath: string; installationId?: number }
export interface RemoteRepository { externalId: string; fullPath: string; defaultBranch: string; private: boolean }
export interface Comparison {
  files: { path: string; status: 'added' | 'modified' | 'removed' | 'renamed'; /** The name before a rename. */ from?: string }[]
  /** The host left files out of the list because the change is too large. Nothing may be concluded from a file not being in it. */
  incomplete: boolean
  commits: { sha: string; author: string; date: string; message: string; paths: string[] }[]
}
export interface HostCapabilities { version: string | null; read: boolean; write: boolean; webhooks: boolean; missing: string[]; /** When the credential stops working, where the host says. */ tokenExpiresAt?: string | null }
export interface ChangeRequestInput {
  /** The new branch to create. */
  branch: string
  /** The branch the change is proposed into. */
  base: string
  /** The commit the new branch starts from: the commit the change was drafted against. */
  baseSha: string
  title: string; body: string; draft: boolean; labels: string[]
  /** Null content deletes the file. `existed` says whether the file is in the base commit. */
  files: { path: string; content: string | null; existed: boolean }[]
}
export interface ChangeRequest { number: number; url: string; state: 'open' | 'merged' | 'closed'; draft: boolean }
export type HostEvent =
  | { type: 'push'; externalId: string; ref: string; sha: string }
  | { type: 'change_request'; externalId: string; number: number; action: 'opened' | 'updated' | 'merged' | 'closed'; sha: string }
export interface LinkedIdentity { externalLogin: string; token: string }

export type CodeHostErrorCode = 'unauthorized' | 'forbidden' | 'not_found' | 'rate_limited' | 'unreachable' | 'unsupported' | 'too_large'
export class CodeHostError extends Error {
  /** Set on `rate_limited` when the host said how long to wait. */
  retryAfterSeconds?: number
  constructor(public code: CodeHostErrorCode, message: string) {
    super(message)
    this.name = 'CodeHostError'
  }
}

/** A list of repositories stops here, 100 to a page. */
export const REPOSITORY_LIST_LIMIT = 1000

export interface CodeHost {
  kind: CodeHostKind
  listRepositories(query?: string): Promise<RemoteRepository[]>
  /** A branch, tag or SHA to a commit SHA. */
  resolveRef(repo: RepoRef, ref: string): Promise<string>
  /** A tar.gz of that commit. */
  fetchArchive(repo: RepoRef, sha: string): Promise<Uint8Array>
  compare(repo: RepoRef, from: string, to: string): Promise<Comparison>
  /** One text file at a commit. Null when the file is not there. */
  readFile(repo: RepoRef, sha: string, path: string): Promise<string | null>
  openChangeRequest(repo: RepoRef, input: ChangeRequestInput): Promise<ChangeRequest>
  getChangeRequest(repo: RepoRef, number: number): Promise<ChangeRequest>
  /** Registers the repository's webhook. `manual` when the credentials may not manage webhooks, so an admin has to add it by hand. */
  ensureWebhook(repo: RepoRef, url: string, secret: string): Promise<'created' | 'exists' | 'manual'>
  /** Null when verification fails. `ignored` for a genuine delivery ASTRA has no use for. */
  parseWebhook(headers: Headers, body: Uint8Array, secrets: WebhookSecrets, now?: Date): Delivery
  /** Writes ASTRA's one comment on a change request, or edits the one it wrote before. `marker` tells its comments apart. */
  upsertComment(repo: RepoRef, number: number, marker: string, body: string): Promise<void>
  userCanRead(identity: LinkedIdentity, repo: RepoRef): Promise<boolean>
  links(repo: RepoRef): { file(path: string, sha: string, line?: number): string; commit(sha: string): string }
  probe(): Promise<HostCapabilities>
}

/** What a person calls a change request on this kind of host. */
export const CHANGE_REQUEST_NAME: Record<CodeHostKind, string> = { github: 'pull request', gitlab: 'merge request' }

/** What the connection form shows for each kind of host. Kept here so no screen names a vendor's address. */
export const HOST_KINDS: { kind: CodeHostKind; label: string; defaultUrl: string; selfHosted: string; tokenHelp: string; app: boolean }[] = [
  {
    kind: 'github', label: 'GitHub', defaultUrl: 'https://github.com', selfHosted: 'GitHub Enterprise Server', app: true,
    tokenHelp: 'A fine-grained personal access token with "Contents: Read-only" and "Metadata: Read-only" on the repositories to review. To let ASTRA open fix pull requests as well, give it "Contents: Read and write" and "Pull requests: Read and write".',
  },
  {
    kind: 'gitlab', label: 'GitLab', defaultUrl: 'https://gitlab.com', selfHosted: 'GitLab Self-Managed or Dedicated', app: false,
    tokenHelp: 'A group or project access token with the read_api and read_repository scopes and at least the Reporter role. A group token covers every project in the group. To let ASTRA open fix merge requests as well, use the api scope and the Developer role.',
  },
]

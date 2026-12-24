import { prNumberOf, type CommitInfo } from '@astra/core'
import type { CodeHost, RepoRef } from './types'

/** What changed between two commits, in the shape the regression explanation uses (spec 8.1). */
export async function compareCommits(host: CodeHost, repo: RepoRef, base: string, head: string): Promise<{ changedFiles: string[]; commits: CommitInfo[] }> {
  const c = await host.compare(repo, base, head)
  return {
    changedFiles: c.files.map((f) => f.path),
    commits: c.commits.map((k) => ({ sha: k.sha, author: k.author, date: k.date, message: k.message, prNumber: prNumberOf(k.message), files: k.paths })),
  }
}

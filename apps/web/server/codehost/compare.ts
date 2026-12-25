import { prNumberOf, type CommitInfo } from '@astra/core'
import { CodeHostError, type CodeHost, type Comparison, type RepoRef } from './types'

/** Every path a comparison touches: a renamed file counts under both its names. */
export const touchedPaths = (c: Comparison): string[] => [...new Set(c.files.flatMap((f) => (f.from ? [f.from, f.path] : [f.path])))]

/** What changed between two commits, in the shape the regression explanation uses (spec 8.1). */
export async function compareCommits(host: CodeHost, repo: RepoRef, base: string, head: string): Promise<{ changedFiles: string[]; commits: CommitInfo[] }> {
  const c = await host.compare(repo, base, head)
  // Without the whole list a rule could be told that nothing it rests on changed. Not knowing is the honest answer.
  if (c.incomplete) throw new CodeHostError('too_large', 'The change between the two commits is too large for the code host to list.')
  return {
    changedFiles: touchedPaths(c),
    commits: c.commits.map((k) => ({ sha: k.sha, author: k.author, date: k.date, message: k.message, prNumber: prNumberOf(k.message), files: k.paths })),
  }
}

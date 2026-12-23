import { Workspace } from '@astra/ai'
import type { CodeHost, RepoRef } from './types'

/** The largest single file a scan will read. Larger files are listed but not opened. */
export const MAX_FILE_BYTES = 400_000

/** Downloads one commit and unpacks it into a workspace. The caller disposes of it. */
export async function fetchSnapshot(host: CodeHost, repo: RepoRef, sha: string, opts: { exclude: string[] }): Promise<Workspace> {
  return Workspace.fromTarGz(await host.fetchArchive(repo, sha), { exclude: opts.exclude, maxFileBytes: MAX_FILE_BYTES })
}

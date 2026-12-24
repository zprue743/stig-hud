import type { Fact, FactValue } from '@astra/core'
import { eq, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { checklistItems, codeHosts, repositories } from '../db/schema'
import { recordFiles, type RecordFile } from '../codehost/record'
import { CHANGE_REQUEST_NAME, type ChangeRequestInput, type CodeHost, type CodeHostKind, type RepoRef } from '../codehost/types'
import { ConflictError, NotFoundError } from '../utils/errors'
import { fixDeps, repoRef } from './fixes'
import { checklistDoc, checklistHead } from './interchange'
import { getProfile } from './profiles'
import { activeChecklist } from './scans'

/** The record files for a repository's active checklist, as they would be written today. */
export async function currentRecord(db: Db, repositoryId: string): Promise<{ files: RecordFile[]; checklistId: string }> {
  const checklist = await activeChecklist(db, repositoryId)
  if (!checklist) throw new NotFoundError('This repository has no checklist yet.')
  const head = await checklistHead(db, checklist.id)
  const { doc } = await checklistDoc(db, checklist.id, head)
  const profile = await getProfile(db, repositoryId)
  return { checklistId: checklist.id, files: recordFiles(doc, { facts: profile.facts as Record<Fact, { value: FactValue; locked: boolean }>, notes: profile.notes }, { slug: head.slug, repository: head.repository }) }
}

/** The record files that differ from what the repository holds at a commit, in the shape a change request takes. */
export async function recordChanges(db: Db, host: CodeHost, repo: RepoRef, repositoryId: string, sha: string): Promise<ChangeRequestInput['files']> {
  const { files } = await currentRecord(db, repositoryId)
  const out: ChangeRequestInput['files'] = []
  for (const f of files) {
    const there = await host.readFile(repo, sha, f.path)
    if (there !== f.content) out.push({ path: f.path, content: f.content, existed: there !== null })
  }
  return out
}

/**
 * Opens a pull or merge request that brings `.stig/` in the repository up to the checklist as it
 * stands. The record is never pushed to a branch directly.
 */
export async function syncRecord(db: Db, repositoryId: string): Promise<{ number: number; url: string; requestName: string; files: number }> {
  const [row] = await db.select({ repo: repositories, kind: codeHosts.kind }).from(repositories).leftJoin(codeHosts, eq(codeHosts.id, repositories.codeHostId)).where(eq(repositories.id, repositoryId))
  if (!row) throw new NotFoundError()
  if (!row.repo.codeHostId) throw new ConflictError('This repository is not connected to a code host, so there is nowhere to write the record.')
  const requestName = CHANGE_REQUEST_NAME[row.kind as CodeHostKind] ?? CHANGE_REQUEST_NAME.github
  const host = await fixDeps().host(db, row.repo.codeHostId)
  const ref = repoRef(row.repo)
  const head = await host.resolveRef(ref, row.repo.defaultBranch)
  const files = await recordChanges(db, host, ref, repositoryId, head)
  if (!files.length) throw new ConflictError(`The record in ${row.repo.defaultBranch} is already up to date.`)
  const { checklistId } = await currentRecord(db, repositoryId)
  const counts = await db.select({ status: checklistItems.status, n: sql<number>`count(*)::int` }).from(checklistItems).where(eq(checklistItems.checklistId, checklistId)).groupBy(checklistItems.status)
  const n = (s: string) => counts.find((c) => c.status === s)?.n ?? 0
  const body = [
    'Brings the `.stig/` record up to the checklist as it stands in ASTRA.', '',
    `Today: ${n('open')} Open, ${n('not_a_finding')} Not a finding, ${n('not_applicable')} Not applicable, ${n('not_reviewed')} Not reviewed.`, '',
    ...files.map((f) => `- \`${f.path}\`${f.existed ? '' : ' (new)'}`), '',
    '_Written by ASTRA. No code is changed by this request._',
  ].join('\n')
  const opened = await host.openChangeRequest(ref, { branch: `stig/record-${head.slice(0, 7)}`, base: row.repo.defaultBranch, baseSha: head, title: 'Update the STIG record', body, draft: false, labels: ['stig'], files })
  return { number: opened.number, url: opened.url, requestName, files: files.length }
}

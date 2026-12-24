import { overlayFor, scannable } from '@astra/ai'
import type { ParsedRule } from '@astra/core'
import type { Db } from '../db/client'
import { getVersion, latestVersion, type BenchmarkVersionRow } from '../repos/catalog'
import { scanDeps } from '../repos/scans'
import { NotFoundError } from './errors'

/** The release asked for, or the newest ASD release in the library. */
export async function libraryVersion(db: Db, versionId?: string): Promise<BenchmarkVersionRow> {
  const version = versionId ? await getVersion(db, versionId) : await latestVersion(db, 'asd')
  if (!version) throw new NotFoundError(versionId ? 'That release is not in the library.' : 'The library has no release yet.')
  return version
}

/** Adds to each rule how the rule pack checks it: the skill family, the methods, and whether a scan can assess it. */
export async function withPack(slug: string, rules: ParsedRule[]) {
  const pack = await scanDeps().pack(slug)
  return rules.map((rule) => {
    const overlay = overlayFor(rule, pack)
    return { rule, family: overlay.family, methods: overlay.methods, scannable: scannable(overlay), notApplicableWhen: overlay.notApplicableWhen ?? null, pathHints: overlay.pathHints ?? [] }
  })
}

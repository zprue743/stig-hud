import { createBundledSource, createDisaSource, type StigSource } from '../jobs/catalog-check'
import { readPackMeta } from './pack'

export type SourceName = 'disa' | 'bundled' | 'upload'

/** Which STIG sources are enabled. ASTRA_STIG_SOURCES is a comma-separated list; the default enables all three. */
export function enabledSources(env: string | undefined = process.env.ASTRA_STIG_SOURCES): SourceName[] {
  const all: SourceName[] = ['disa', 'bundled', 'upload']
  if (!env?.trim()) return all
  const wanted = env.split(',').map((s) => s.trim().toLowerCase())
  return all.filter((s) => wanted.includes(s))
}

/** The automatic sources for a pack, DISA first so a live release wins over the bundled copy. */
export function sourcesForPack(slug: string): StigSource[] {
  const pack = readPackMeta(slug)
  const enabled = enabledSources()
  const out: StigSource[] = []
  if (enabled.includes('disa')) out.push(createDisaSource(pack.downloadStem))
  if (enabled.includes('bundled')) out.push(createBundledSource(pack.catalogDir))
  return out
}

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { extractXccdfFromZip, parseXccdf } from '@astra/core'
import { and, eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { catalogChecks } from '../db/schema'
import { importBenchmark, latestVersion, type CatalogSource } from '../repos/catalog'
import { publish } from '../utils/bus'

type Release = { version: number; release: number }

export interface StigSource {
  name: CatalogSource
  /** Files this source has that are newer than `current`. Throws when the source cannot be reached. */
  fetchNewer(current: Release | null): Promise<{ xccdf: string }[]>
}

const DISA_BASE = 'https://dl.dod.cyber.mil/wp-content/uploads/stigs/zip'

const isNewer = (a: Release, b: Release | null) => !b || a.version > b.version || (a.version === b.version && a.release > b.release)

/** DISA publishes no index, so the check asks for the next release and the next version by name. */
export function disaCandidates(stem: string, current: Release): string[] {
  return [
    `${DISA_BASE}/${stem}_V${current.version}R${current.release + 1}_STIG.zip`,
    `${DISA_BASE}/${stem}_V${current.version + 1}R1_STIG.zip`,
  ]
}

export function createDisaSource(stem: string, fetchImpl: typeof fetch = fetch): StigSource {
  return {
    name: 'disa',
    async fetchNewer(current) {
      if (!current) return []
      const found: { xccdf: string }[] = []
      for (const url of disaCandidates(stem, current)) {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) })
        if (res.status === 404) continue
        if (!res.ok) throw new Error(`DISA answered ${res.status} for ${url}`)
        const xccdf = await extractXccdfFromZip(new Uint8Array(await res.arrayBuffer()))
        const parsed = parseXccdf(xccdf)
        if (isNewer(parsed, current)) found.push({ xccdf })
      }
      return found
    },
  }
}

export function createBundledSource(dir: string): StigSource {
  return {
    name: 'bundled',
    async fetchNewer(current) {
      const found: { xccdf: string; rel: Release }[] = []
      for (const name of readdirSync(dir).sort()) {
        if (!/xccdf\.xml$/i.test(name)) continue
        const xccdf = readFileSync(path.join(dir, name), 'utf8')
        const parsed = parseXccdf(xccdf)
        if (isNewer(parsed, current)) found.push({ xccdf, rel: parsed })
      }
      return found.sort((a, b) => a.rel.version - b.rel.version || a.rel.release - b.rel.release).map(({ xccdf }) => ({ xccdf }))
    },
  }
}

/**
 * Every new release keeps its own row, which makes up the check history. A check that found nothing, or that
 * failed, replaces the source's previous row with the same result, so nightly checks only move the time forward.
 */
async function recordCheck(db: Db, slug: string, check: { source: CatalogSource; result: 'no_change' | 'new_version' | 'error'; detail: string }) {
  await db.transaction(async (tx) => {
    if (check.result !== 'new_version') {
      await tx.delete(catalogChecks).where(and(eq(catalogChecks.source, check.source), eq(catalogChecks.result, check.result)))
    }
    await tx.insert(catalogChecks).values(check)
    await publish(tx, { type: 'catalog.changed', teamId: null, slug })
  })
}

/**
 * Asks each source for releases newer than the newest stored one and imports them. Never throws:
 * a source that fails is recorded in `catalog_checks` and the next source still runs.
 */
export async function runCatalogCheck(
  db: Db,
  slug: string,
  sources: StigSource[],
): Promise<{ result: 'no_change' | 'new_version' | 'error'; versionIds: string[] }> {
  const versionIds: string[] = []
  let errors = 0
  for (const source of sources) {
    try {
      const current = await latestVersion(db, slug)
      const files = await source.fetchNewer(current)
      const created: string[] = []
      for (const { xccdf } of files) {
        const parsed = parseXccdf(xccdf)
        const r = await importBenchmark(db, { slug, parsed, xccdf, source: source.name })
        if (!r.created) continue
        versionIds.push(r.versionId)
        created.push(`V${parsed.version}R${parsed.release}`)
      }
      await recordCheck(db, slug, {
        source: source.name,
        result: created.length ? 'new_version' : 'no_change',
        detail: created.length ? `Imported ${created.join(', ')}.` : '',
      })
    } catch (e) {
      errors++
      await recordCheck(db, slug, { source: source.name, result: 'error', detail: (e as Error).message.slice(0, 2000) })
    }
  }
  const result = versionIds.length ? 'new_version' : errors === sources.length && sources.length > 0 ? 'error' : 'no_change'
  return { result, versionIds }
}

import { createHash } from 'node:crypto'
import type { ParsedBenchmark, ParsedRule, Severity } from '@astra/core'
import { and, asc, desc, eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { benchmarks, benchmarkVersions, rules } from '../db/schema'
import { publish } from '../utils/bus'

export type CatalogSource = 'disa' | 'bundled' | 'upload'

export interface BenchmarkVersionRow {
  id: string
  benchmarkId: string
  slug: string
  title: string
  version: number
  release: number
  releaseDate: string | null
  source: CatalogSource
  sha256: string
  ruleCount: number
  createdAt: Date
}

const versionColumns = {
  id: benchmarkVersions.id,
  benchmarkId: benchmarkVersions.benchmarkId,
  slug: benchmarks.slug,
  title: benchmarks.title,
  version: benchmarkVersions.version,
  release: benchmarkVersions.release,
  releaseDate: benchmarkVersions.releaseDate,
  source: benchmarkVersions.source,
  sha256: benchmarkVersions.sha256,
  ruleCount: benchmarkVersions.ruleCount,
  createdAt: benchmarkVersions.createdAt,
}

export function sha256Hex(s: string): string {
  return createHash('sha256').update(s).digest('hex')
}

/**
 * Stores one release of a benchmark with its rules. Importing a file that is already stored
 * (same SHA-256, or same version and release of the same benchmark) changes nothing.
 */
export async function importBenchmark(
  db: Db,
  input: { slug: string; parsed: ParsedBenchmark; xccdf: string; source: CatalogSource },
): Promise<{ versionId: string; created: boolean }> {
  const sha256 = sha256Hex(input.xccdf)
  return db.transaction(async (tx) => {
    await tx.insert(benchmarks).values({ slug: input.slug, title: input.parsed.title }).onConflictDoNothing()
    const [bench] = await tx.select().from(benchmarks).where(eq(benchmarks.slug, input.slug))
    const [existing] = await tx
      .select({ id: benchmarkVersions.id, sha256: benchmarkVersions.sha256, version: benchmarkVersions.version, release: benchmarkVersions.release })
      .from(benchmarkVersions)
      .where(eq(benchmarkVersions.benchmarkId, bench!.id))
      .then((rows) => rows.filter((r) => r.sha256 === sha256 || (r.version === input.parsed.version && r.release === input.parsed.release)))
    if (existing) return { versionId: existing.id, created: false }

    const [version] = await tx
      .insert(benchmarkVersions)
      .values({
        benchmarkId: bench!.id,
        version: input.parsed.version,
        release: input.parsed.release,
        releaseDate: input.parsed.releaseDate,
        source: input.source,
        sha256,
        ruleCount: input.parsed.rules.length,
        xccdf: input.xccdf,
      })
      .returning({ id: benchmarkVersions.id })
    const rows = input.parsed.rules.map((r, ordinal) => ({ benchmarkVersionId: version!.id, ordinal, ...r }))
    for (let i = 0; i < rows.length; i += 200) await tx.insert(rules).values(rows.slice(i, i + 200))
    await publish(tx, { type: 'catalog.changed', teamId: null, slug: input.slug })
    return { versionId: version!.id, created: true }
  })
}

export async function listVersions(db: Db, slug?: string): Promise<BenchmarkVersionRow[]> {
  const q = db.select(versionColumns).from(benchmarkVersions).innerJoin(benchmarks, eq(benchmarks.id, benchmarkVersions.benchmarkId))
  const rows = await (slug ? q.where(eq(benchmarks.slug, slug)) : q).orderBy(
    asc(benchmarks.slug),
    desc(benchmarkVersions.version),
    desc(benchmarkVersions.release),
  )
  return rows as BenchmarkVersionRow[]
}

export async function getVersion(db: Db, versionId: string): Promise<BenchmarkVersionRow | null> {
  const [row] = await db
    .select(versionColumns)
    .from(benchmarkVersions)
    .innerJoin(benchmarks, eq(benchmarks.id, benchmarkVersions.benchmarkId))
    .where(eq(benchmarkVersions.id, versionId))
  return (row as BenchmarkVersionRow | undefined) ?? null
}

export async function latestVersion(db: Db, slug: string): Promise<BenchmarkVersionRow | null> {
  return (await listVersions(db, slug))[0] ?? null
}

type RuleRow = typeof rules.$inferSelect

function toParsedRule(r: RuleRow): ParsedRule {
  return {
    groupId: r.groupId,
    ruleId: r.ruleId,
    stigId: r.stigId,
    severity: r.severity as Severity,
    title: r.title,
    discussion: r.discussion,
    checkText: r.checkText,
    fixText: r.fixText,
    ccis: r.ccis,
    legacyIds: r.legacyIds,
    contentHash: r.contentHash,
  }
}

export async function getRules(db: Db, versionId: string): Promise<ParsedRule[]> {
  const rows = await db.select().from(rules).where(eq(rules.benchmarkVersionId, versionId)).orderBy(asc(rules.ordinal))
  return rows.map(toParsedRule)
}

export async function getRule(db: Db, versionId: string, groupId: string): Promise<ParsedRule | null> {
  const [row] = await db.select().from(rules).where(and(eq(rules.benchmarkVersionId, versionId), eq(rules.groupId, groupId)))
  return row ? toParsedRule(row) : null
}

/** The slug of the benchmark already stored under this title, so another release of it joins that benchmark. */
export async function slugForTitle(db: Db, title: string): Promise<string | null> {
  const want = title.trim().toLowerCase()
  const rows = await db.select({ slug: benchmarks.slug, title: benchmarks.title }).from(benchmarks)
  return rows.find((r) => r.title.trim().toLowerCase() === want)?.slug ?? null
}

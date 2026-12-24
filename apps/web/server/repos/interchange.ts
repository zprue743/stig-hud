import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import {
  CKL_STATUS, ChecklistFormatError, EMPTY_TARGET, exportCkl, exportCklb, parseChecklistFile, parseChecklistStigs, previewImport, reviewDueAt,
  type ChecklistDoc, type ItemState, type ParsedChecklist, type Severity, type Status, type TargetInfo,
} from '@astra/core'
import type { Db } from '../db/client'
import { benchmarkVersions, benchmarks, checklistItems, checklists, evidence, itemEvents, repositories, rules, settings, teams } from '../db/schema'
import { getRules, listVersions, slugForTitle, type BenchmarkVersionRow } from './catalog'
import { announceChecklist, listItems } from './checklists'
import { toCsv } from '../utils/csv'
import { ConflictError, NotFoundError } from '../utils/errors'

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type ItemRecord = typeof checklistItems.$inferSelect

const toState = (i: ItemRecord): ItemState => ({
  groupId: i.groupId, status: i.status as Status, findingDetails: i.findingDetails, comments: i.comments,
  severityOverride: i.severityOverride as Severity | null, overrideJustification: i.overrideJustification, needsRereview: i.needsRereview,
})

export async function checklistHead(db: Db | Tx, checklistId: string) {
  const [c] = await db
    .select({
      id: checklists.id, state: checklists.state, target: checklists.target, versionId: checklists.benchmarkVersionId,
      version: benchmarkVersions.version, release: benchmarkVersions.release, releaseDate: benchmarkVersions.releaseDate,
      title: benchmarks.title, slug: benchmarks.slug, repository: repositories.fullPath,
    })
    .from(checklists)
    .innerJoin(benchmarkVersions, eq(benchmarkVersions.id, checklists.benchmarkVersionId))
    .innerJoin(benchmarks, eq(benchmarks.id, benchmarkVersions.benchmarkId))
    .innerJoin(repositories, eq(repositories.id, checklists.repositoryId))
    .where(eq(checklists.id, checklistId))
  if (!c) throw new NotFoundError('That checklist was not found.')
  return c
}

/** The checklist as the document the exporters take, with code citations appended to finding details. */
export async function checklistDoc(db: Db, checklistId: string, known?: Awaited<ReturnType<typeof checklistHead>>) {
  const head = known ?? await checklistHead(db, checklistId)
  const items = await db.select().from(checklistItems).where(eq(checklistItems.checklistId, checklistId))
  const cites = await db
    .select({ itemId: evidence.checklistItemId, path: evidence.path, startLine: evidence.startLine, endLine: evidence.endLine, commitSha: evidence.commitSha })
    .from(evidence)
    .where(and(eq(evidence.kind, 'code'), inArray(evidence.checklistItemId, items.length ? items.map((i) => i.id) : ['00000000-0000-0000-0000-000000000000'])))
    .orderBy(asc(evidence.createdAt), asc(evidence.id))
  const citeLines = new Map<string, string[]>()
  for (const c of cites) if (c.itemId) citeLines.set(c.itemId, [...(citeLines.get(c.itemId) ?? []), `${c.path}:${c.startLine}-${c.endLine} @ ${c.commitSha}`])
  const doc: ChecklistDoc = {
    benchmarkTitle: head.title, version: head.version, release: head.release, releaseDate: head.releaseDate,
    target: { ...EMPTY_TARGET, ...(head.target as Partial<TargetInfo>) },
    rules: await getRules(db, head.versionId),
    items: items.map((i) => {
      const lines = citeLines.get(i.id)
      const state = toState(i)
      return lines ? { ...state, findingDetails: [state.findingDetails, ...lines].filter(Boolean).join('\n') } : state
    }),
  }
  return { head, doc, items }
}

export type ExportFormat = 'cklb' | 'ckl' | 'csv'
export interface ExportedFile { fileName: string; contentType: string; body: string }
const SEVERITY_LABEL: Record<Severity, string> = { high: 'CAT I', medium: 'CAT II', low: 'CAT III' }
const STATUS_LABEL: Record<Status, string> = { not_reviewed: 'Not reviewed', open: 'Open', not_a_finding: 'Not a finding', not_applicable: 'Not applicable' }

/** The checklist as a STIG Viewer file or a CSV. Code citations are appended to finding details (spec section 10). */
export async function exportChecklist(db: Db, checklistId: string, format: ExportFormat): Promise<ExportedFile> {
  const head = await checklistHead(db, checklistId)
  const base = `${head.repository.replace(/[^\w.-]+/g, '-')}-${head.slug}-v${head.version}r${head.release}`
  if (format === 'csv') {
    const rows = await db
      .select({
        groupId: checklistItems.groupId, stigId: rules.stigId, severity: sql<Severity>`coalesce(${checklistItems.severityOverride}, ${rules.severity})`,
        status: checklistItems.status, title: rules.title, findingDetails: checklistItems.findingDetails, comments: checklistItems.comments,
      })
      .from(checklistItems)
      .innerJoin(rules, and(eq(rules.benchmarkVersionId, head.versionId), eq(rules.groupId, checklistItems.groupId)))
      .where(eq(checklistItems.checklistId, checklistId))
      .orderBy(asc(rules.ordinal))
    const body = toCsv(
      ['Group ID', 'STIG ID', 'Severity', 'Status', 'Title', 'Finding details', 'Comments'],
      rows.map((r) => [r.groupId, r.stigId, SEVERITY_LABEL[r.severity], STATUS_LABEL[r.status as Status], r.title, r.findingDetails, r.comments]),
    )
    return { fileName: `${base}.csv`, contentType: 'text/csv; charset=utf-8', body }
  }
  const { doc } = await checklistDoc(db, checklistId, head)
  return format === 'cklb'
    ? { fileName: `${base}.cklb`, contentType: 'application/json; charset=utf-8', body: exportCklb(doc) }
    : { fileName: `${base}.ckl`, contentType: 'application/xml; charset=utf-8', body: exportCkl(doc) }
}

/** Picks the STIG in the file that this checklist is for: the one sharing the most rules with it. */
function stigFor(stigs: ParsedChecklist[], groupIds: Set<string>): ParsedChecklist {
  const scored = stigs.map((s) => ({ s, n: s.items.filter((i) => groupIds.has(i.groupId)).length })).sort((a, b) => b.n - a.n)
  return scored[0]!.s
}

export async function previewChecklistImport(db: Db, checklistId: string, text: string) {
  const head = await checklistHead(db, checklistId)
  const current = await db.select().from(checklistItems).where(eq(checklistItems.checklistId, checklistId))
  const incoming = stigFor(parseChecklistStigs(text), new Set(current.map((i) => i.groupId)))
  const preview = previewImport(current.map(toState), incoming, head)
  const titles = new Map((await listItems(db, checklistId, {})).map((i) => [i.groupId, { title: i.title, severity: i.severity }]))
  return {
    format: incoming.format, benchmarkTitle: incoming.benchmarkTitle, version: incoming.version, release: incoming.release,
    versionMismatch: preview.versionMismatch, unmatched: preview.unmatched,
    changes: preview.changes.map((c) => ({ ...c, ...titles.get(c.groupId)! })),
  }
}

/** The re-review interval in force for a repository's team. */
async function intervalForRepository(db: Db | Tx, repositoryId: string): Promise<number | null> {
  const [row] = await db.select({ s: teams.settings }).from(repositories).innerJoin(teams, eq(teams.id, repositories.teamId)).where(eq(repositories.id, repositoryId))
  const team = (row?.s ?? {}) as { reviewIntervalDays?: number | null }
  if ('reviewIntervalDays' in team) return team.reviewIntervalDays ?? null
  const [s] = await db.select({ days: settings.reviewIntervalDays }).from(settings)
  return s?.days === undefined ? 90 : s.days
}

/** The columns an answer taken from a file sets. A file is a record of what someone decided elsewhere, so it is taken as written. */
function importedColumns(to: ItemState, cur: { status: string; openedAt: Date | null } | null, actorId: string, now: Date, interval: number | null) {
  const answered = to.status !== 'not_reviewed'
  return {
    status: to.status,
    findingDetails: to.findingDetails,
    comments: to.comments,
    severityOverride: to.severityOverride,
    overrideJustification: to.severityOverride ? to.overrideJustification : '',
    reviewedBy: answered ? actorId : null,
    reviewedAt: answered ? now : null,
    reviewedCommit: null,
    decidedManually: true,
    reviewIntervalDays: null,
    reviewDueAt: to.status === 'not_a_finding' ? reviewDueAt(now, interval) : null,
    openedAt: to.status === 'open' ? (cur?.status === 'open' ? cur.openedAt : now) : null,
  }
}

/** Applies the file's answers for the confirmed rules only. Each becomes an `imported` event naming the file. */
export async function applyChecklistImport(db: Db, checklistId: string, text: string, fileName: string, groupIds: string[], actorId: string, now = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(checklists).where(eq(checklists.id, checklistId)).for('update')
    if (!c) throw new NotFoundError('That checklist was not found.')
    if (c.state !== 'active') throw new ConflictError('This checklist is archived and can no longer be changed.')
    const head = await checklistHead(tx, checklistId)
    const current = await tx.select().from(checklistItems).where(eq(checklistItems.checklistId, checklistId))
    const byGroup = new Map(current.map((i) => [i.groupId, i]))
    const incoming = stigFor(parseChecklistStigs(text), new Set(byGroup.keys()))
    const confirmed = new Set(groupIds)
    const interval = await intervalForRepository(tx, c.repositoryId)
    const changes = previewImport(current.map(toState), incoming, head).changes.filter((ch) => confirmed.has(ch.groupId))
    for (const ch of changes) {
      const cur = byGroup.get(ch.groupId)!
      await tx.update(checklistItems).set({ ...importedColumns(ch.to, cur, actorId, now, interval), version: cur.version + 1 }).where(eq(checklistItems.id, cur.id))
    }
    if (changes.length) {
      await tx.insert(itemEvents).values(changes.map((ch) => ({
        checklistItemId: byGroup.get(ch.groupId)!.id, actor: actorId, kind: 'imported', payload: { from: ch.from.status, to: ch.to.status, fileName }, at: now,
      })))
      await announceChecklist(tx, checklistId)
    }
    return changes.length
  })
}

export interface FromFileResult {
  checklistId: string; versionId: string; matched: number; unmatched: string[]; flagged: string[]; upgradeAvailable: boolean; skippedStigs: string[]
}

const newerThan = (a: BenchmarkVersionRow, b: BenchmarkVersionRow) => a.version > b.version || (a.version === b.version && a.release > b.release)

/**
 * Creates a checklist already filled in from a CKL or CKLB (spec section 10). It goes on the file's own
 * release when the library has it, else on the release sharing the most rules, and then rules whose
 * revision differs from the file's are flagged for another look.
 */
export async function createChecklistFromFile(db: Db, repositoryId: string, text: string, fileName: string, actorId: string, now = new Date()): Promise<FromFileResult> {
  const stigs = parseChecklistStigs(text)
  const all = await listVersions(db)
  const groupsOf = new Map<string, Map<string, string>>()
  const ruleRows = all.length
    ? await db.select({ v: rules.benchmarkVersionId, groupId: rules.groupId, ruleId: rules.ruleId }).from(rules).where(inArray(rules.benchmarkVersionId, all.map((v) => v.id)))
    : []
  for (const r of ruleRows) groupsOf.set(r.v, (groupsOf.get(r.v) ?? new Map()).set(r.groupId, r.ruleId))

  let chosen: { stig: ParsedChecklist; version: BenchmarkVersionRow; exact: boolean } | undefined
  const skippedStigs: string[] = []
  for (const stig of stigs) {
    const slug = await slugForTitle(db, stig.benchmarkTitle)
    const pool = slug ? all.filter((v) => v.slug === slug) : all
    const exact = slug ? pool.find((v) => v.version === stig.version && v.release === stig.release) : undefined
    const overlap = (v: BenchmarkVersionRow) => stig.items.filter((i) => groupsOf.get(v.id)?.has(i.groupId)).length
    const best = exact ?? [...pool].sort((a, b) => overlap(b) - overlap(a) || (newerThan(a, b) ? -1 : 1))[0]
    if (!chosen && best && overlap(best) > 0) chosen = { stig, version: best, exact: exact !== undefined }
    else skippedStigs.push(stig.benchmarkTitle || 'Untitled STIG')
  }
  if (!chosen) {
    throw new ChecklistFormatError(`The library has no STIG that matches this file (${skippedStigs.join(', ')}). Add that STIG to the library first.`)
  }
  const { stig, version } = chosen
  const known = groupsOf.get(version.id)!
  const incoming = new Map(stig.items.map((i) => [i.groupId, i]))
  const unmatched = stig.items.filter((i) => !known.has(i.groupId)).map((i) => i.groupId)
  const flagged = chosen.exact ? [] : [...incoming.keys()].filter((g) => known.has(g) && stig.ruleIds[g] && stig.ruleIds[g] !== known.get(g))
  const flaggedSet = new Set(flagged)
  const interval = await intervalForRepository(db, repositoryId)

  const checklistId = await db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from ${repositories} where ${repositories.id} = ${repositoryId} for update`)
    const [active] = await tx
      .select({ id: checklists.id })
      .from(checklists)
      .innerJoin(benchmarkVersions, eq(benchmarkVersions.id, checklists.benchmarkVersionId))
      .where(and(eq(checklists.repositoryId, repositoryId), eq(checklists.state, 'active'), eq(benchmarkVersions.benchmarkId, version.benchmarkId)))
    if (active) {
      throw new ConflictError('This repository already has a checklist for that STIG. Open it and import the file there to merge the answers.', { checklistId: active.id })
    }
    const [c] = await tx.insert(checklists).values({ repositoryId, benchmarkVersionId: version.id, target: { ...stig.target } }).returning({ id: checklists.id })
    const ordered = await tx.select({ groupId: rules.groupId }).from(rules).where(eq(rules.benchmarkVersionId, version.id)).orderBy(asc(rules.ordinal))
    const rows = ordered.map(({ groupId }) => {
      const inc = incoming.get(groupId)
      const answered = inc && inc.status !== 'not_reviewed'
      return {
        checklistId: c!.id, groupId,
        ...(inc ? importedColumns(inc, null, actorId, now, interval) : {}),
        ...(answered ? { reviewedVersionId: version.id } : {}),
        ...(answered && flaggedSet.has(groupId) ? { needsRereview: true, rereviewReason: 'rule_changed' } : {}),
      }
    })
    const created: { id: string; groupId: string }[] = []
    for (let i = 0; i < rows.length; i += 200) {
      created.push(...await tx.insert(checklistItems).values(rows.slice(i, i + 200)).returning({ id: checklistItems.id, groupId: checklistItems.groupId }))
    }
    const events = created
      .filter((r) => (incoming.get(r.groupId)?.status ?? 'not_reviewed') !== 'not_reviewed')
      .map((r) => ({
        checklistItemId: r.id, actor: actorId, kind: 'imported', at: now,
        payload: { from: 'not_reviewed', to: incoming.get(r.groupId)!.status, fileName, fileStatus: CKL_STATUS[incoming.get(r.groupId)!.status], ...(flaggedSet.has(r.groupId) ? { ruleChanged: true } : {}) },
      }))
    for (let i = 0; i < events.length; i += 500) await tx.insert(itemEvents).values(events.slice(i, i + 500))
    await announceChecklist(tx, c!.id)
    return c!.id
  })
  const pool = all.filter((v) => v.benchmarkId === version.benchmarkId)
  return {
    checklistId, versionId: version.id, matched: stig.items.length - unmatched.length, unmatched, flagged,
    upgradeAvailable: pool.some((v) => newerThan(v, version)), skippedStigs,
  }
}

export { ChecklistFormatError, parseChecklistFile }

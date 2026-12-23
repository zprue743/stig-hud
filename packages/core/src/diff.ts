import { normalizeText } from './hash'
import type { ParsedRule } from './types'

export type ChangedField = 'severity' | 'title' | 'discussion' | 'checkText' | 'fixText'
export interface RuleChange { from: ParsedRule; to: ParsedRule; fields: ChangedField[] }
export interface BenchmarkDiff {
  unchanged: string[]
  changed: RuleChange[]
  added: ParsedRule[]
  removed: ParsedRule[]
  /** Unchanged rules whose group ID is different in the new version. */
  renumbered: { from: string; to: string }[]
}

const FIELDS: ChangedField[] = ['severity', 'title', 'discussion', 'checkText', 'fixText']

/**
 * Compares two versions of a benchmark. Rules are matched by group ID, then STIG ID, then by the
 * new rule listing the old group ID as a legacy ID. `unchanged` holds the new version's group IDs.
 */
export function diffBenchmarks(prev: ParsedRule[], next: ParsedRule[]): BenchmarkDiff {
  const free = new Set(prev)
  const byGroup = new Map(prev.map((r) => [r.groupId, r]))
  const byStig = new Map<string, ParsedRule[]>()
  for (const r of prev) {
    if (!r.stigId) continue
    byStig.set(r.stigId, [...(byStig.get(r.stigId) ?? []), r])
  }
  const take = (r: ParsedRule | undefined) => (r && free.delete(r) ? r : undefined)

  const match = new Map<ParsedRule, ParsedRule>()
  for (const n of next) {
    const m = take(byGroup.get(n.groupId))
    if (m) match.set(n, m)
  }
  for (const n of next) {
    if (match.has(n) || !n.stigId) continue
    const m = (byStig.get(n.stigId) ?? []).find((c) => free.has(c))
    if (take(m)) match.set(n, m!)
  }
  for (const n of next) {
    if (match.has(n)) continue
    const m = n.legacyIds.map((id) => byGroup.get(id)).find((c) => c && free.has(c))
    if (take(m)) match.set(n, m!)
  }

  const diff: BenchmarkDiff = { unchanged: [], changed: [], added: [], removed: [...free], renumbered: [] }
  for (const n of next) {
    const p = match.get(n)
    if (!p) {
      diff.added.push(n)
      continue
    }
    const fields = FIELDS.filter((f) => normalizeText(p[f]) !== normalizeText(n[f]))
    if (fields.length === 0) {
      diff.unchanged.push(n.groupId)
      if (p.groupId !== n.groupId) diff.renumbered.push({ from: p.groupId, to: n.groupId })
    }
    else diff.changed.push({ from: p, to: n, fields })
  }
  return diff
}

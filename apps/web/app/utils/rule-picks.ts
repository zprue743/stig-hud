import { SEVERITIES, type Severity } from '@astra/core/browser'
import { CAT_LABEL } from './labels'

/** One severity category in a rule picker: its rules, and how much of it is selected. */
export interface CategoryPick { severity: Severity; label: string; ids: string[]; selected: number; all: boolean }

/** The categories that have rules to pick, most serious first. */
export function categoryPicks(rules: readonly { groupId: string; severity: Severity }[], picked: ReadonlySet<string>): CategoryPick[] {
  return SEVERITIES.map((severity) => {
    const ids = rules.filter((r) => r.severity === severity).map((r) => r.groupId)
    const selected = ids.filter((id) => picked.has(id)).length
    return { severity, label: CAT_LABEL[severity], ids, selected, all: ids.length > 0 && selected === ids.length }
  }).filter((g) => g.ids.length > 0)
}

/** Selects every one of `ids`; when all of them are selected already, takes them away instead. Returns a new set. */
export function togglePicks(picked: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  const next = new Set(picked)
  const all = ids.length > 0 && ids.every((id) => next.has(id))
  for (const id of ids) {
    if (all) next.delete(id)
    else next.add(id)
  }
  return next
}

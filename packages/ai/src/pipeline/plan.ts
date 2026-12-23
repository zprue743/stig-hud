import type { ParsedRule } from '@astra/core'
import picomatch from 'picomatch'
import { scannable, type Pack, type RuleOverlay } from '../pack'
import type { ScanScope } from './types'

/** A selected rule that a scan cannot assess: its check needs documents or an interview, or it is not in the checklist. */
export class NotScannableError extends Error {
  constructor(public groupIds: string[], public unknown: string[] = []) {
    super([
      groupIds.length ? `A scan cannot assess ${groupIds.join(', ')}: ${groupIds.length === 1 ? 'its check needs' : 'their checks need'} documents or an interview, not code.` : '',
      unknown.length ? `Not in this checklist: ${unknown.join(', ')}.` : '',
    ].filter(Boolean).join(' '))
    this.name = 'NotScannableError'
  }
}

/** The overlay for a rule. A rule the pack does not know yet (a new release) is scanned under the pack's general family. */
export function overlayFor(rule: ParsedRule, pack: Pack): RuleOverlay {
  return pack.overlay.get(rule.stigId) ?? { family: `${pack.slug}-configuration`, methods: ['code', 'config'] }
}

/** The rules a scan will assess, grouped by family and sorted so the plan is the same every time. */
export function planRules(rules: ParsedRule[], pack: Pack, scope: ScanScope): { family: string; rules: ParsedRule[] }[] {
  let chosen: ParsedRule[]
  if (scope.kind === 'rules') {
    const byGroup = new Map(rules.map((r) => [r.groupId, r]))
    const unknown = scope.groupIds.filter((g) => !byGroup.has(g))
    const picked = scope.groupIds.flatMap((g) => byGroup.get(g) ?? [])
    const refused = picked.filter((r) => !scannable(overlayFor(r, pack))).map((r) => r.groupId)
    if (unknown.length || refused.length) throw new NotScannableError(refused, unknown)
    chosen = [...new Set(picked)]
  } else if (scope.kind === 'changed') {
    const changed = new Set(scope.changedPaths)
    const never = new Set(scope.neverAssessed)
    chosen = rules.filter((r) => {
      const o = overlayFor(r, pack)
      if (!scannable(o)) return false
      if (never.has(r.groupId)) return true
      if ((scope.priorEvidencePaths[r.groupId] ?? []).some((p) => changed.has(p))) return true
      if (!o.pathHints?.length) return false
      const hinted = picomatch(o.pathHints, { dot: true })
      return scope.changedPaths.some((p) => hinted(p))
    })
  } else {
    chosen = rules.filter((r) => scannable(overlayFor(r, pack)))
  }
  const families = new Map<string, ParsedRule[]>()
  for (const r of chosen) {
    const family = overlayFor(r, pack).family
    families.set(family, [...(families.get(family) ?? []), r])
  }
  return [...families].sort(([a], [b]) => a.localeCompare(b)).map(([family, list]) => ({ family, rules: list.sort((a, b) => a.groupId.localeCompare(b.groupId)) }))
}

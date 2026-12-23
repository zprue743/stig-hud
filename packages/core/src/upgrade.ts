import type { BenchmarkDiff } from './diff'
import type { ItemState } from './types'

export interface UpgradePlan {
  /** One item per rule of the new version. */
  items: ItemState[]
  /** For each new item that continues an old one: new group ID to old group ID. */
  source: Record<string, string>
  carried: number
  flagged: string[]
  added: string[]
  removed: string[]
}

const fresh = (groupId: string): ItemState => ({
  groupId, status: 'not_reviewed', findingDetails: '', comments: '', severityOverride: null, overrideJustification: '', needsRereview: false,
})

/**
 * Moves a checklist's answers onto a newer version of its benchmark (spec section 6.3).
 * Answers carry forward. Where the rule's text or severity changed, a reviewed answer is kept but flagged for another look.
 */
export function planUpgrade(items: ItemState[], diff: BenchmarkDiff): UpgradePlan {
  const old = new Map(items.map((i) => [i.groupId, i]))
  const renumbered = new Map(diff.renumbered.map((r) => [r.to, r.from]))
  const plan: UpgradePlan = { items: [], source: {}, carried: 0, flagged: [], added: [], removed: diff.removed.map((r) => r.groupId) }

  const carry = (toId: string, fromId: string, changed: boolean) => {
    const prev = old.get(fromId) ?? fresh(fromId)
    const flag = changed && prev.status !== 'not_reviewed'
    plan.items.push({ ...prev, groupId: toId, needsRereview: prev.needsRereview || flag })
    plan.source[toId] = fromId
    plan.carried++
    if (flag) plan.flagged.push(toId)
  }
  for (const id of diff.unchanged) carry(id, renumbered.get(id) ?? id, false)
  for (const c of diff.changed) carry(c.to.groupId, c.from.groupId, true)
  for (const r of diff.added) {
    plan.items.push(fresh(r.groupId))
    plan.added.push(r.groupId)
  }
  return plan
}

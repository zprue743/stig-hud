import type { Status } from '@astra/core'
import { STATUS_LABEL } from './labels'

export interface HistoryEvent { kind: string; payload: unknown; actorName: string | null; actor: string }

/** One line of an item's history, in plain words. */
export function describeEvent(e: HistoryEvent): string {
  const p = (e.payload ?? {}) as Record<string, unknown>
  const who = e.actorName ?? (e.actor === 'system' ? '' : 'Someone')
  const status = (v: unknown) => STATUS_LABEL[v as Status] ?? String(v ?? '')
  const by = (text: string) => (who ? `${who} ${text}` : text.charAt(0).toUpperCase() + text.slice(1))
  switch (e.kind) {
    case 'status_changed':
      return p.to === 'not_reviewed' ? by('set back to Not reviewed') : by(`marked ${status(p.to)}`)
    case 'reconfirmed':
      return by(`confirmed ${status(p.to)}`)
    case 'imported':
      return by(`imported ${status(p.to)} from ${String(p.fileName ?? 'a file')}`)
    case 'evidence_added':
      return by(`attached ${String(p.label ?? 'evidence')}`)
    case 'evidence_removed':
      return by(`removed ${String(p.label ?? 'evidence')} from the evidence`)
    case 'flagged_rereview':
      return p.reason === 'review_due' ? 'Came up for its timed re-review' : 'Flagged for another look'
    case 'upgraded':
      if (p.change === 'added') return `New in ${String(p.to)}`
      return p.change === 'changed' ? `Carried to ${String(p.to)}. The rule changed, so it needs another look` : `Carried to ${String(p.to)}`
    case 'plan_changed':
      return by(`updated the plan${p.scheduledCompletion ? `: due ${String(p.scheduledCompletion)}` : ''}`)
    case 'decision_flag_changed':
      return p.needsDecision ? by(`tagged this for a decision from leadership: ${String(p.reason ?? '')}`) : by('removed the leadership tag')
    case 'review_date_moved':
      return by(`moved the review date earlier, from ${String(p.from).slice(0, 10)} to ${String(p.to).slice(0, 10)}`)
    default:
      return e.kind.replaceAll('_', ' ')
  }
}

/** The short state sentence shown on a strip card. */
export function stateLine(i: { status: Status; needsRereview: boolean }): string {
  const base = i.status === 'not_reviewed' ? 'Nobody has reviewed this rule yet.' : `Marked ${STATUS_LABEL[i.status]}.`
  return i.needsRereview ? `${base} Needs another look.` : base
}

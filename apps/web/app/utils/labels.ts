import type { Severity, Status } from '@astra/core'

export const STATUS_LABEL: Record<Status, string> = {
  not_reviewed: 'Not reviewed',
  open: 'Open',
  not_a_finding: 'Not a finding',
  not_applicable: 'Not applicable',
}
export const CAT_LABEL: Record<Severity, string> = { high: 'CAT I', medium: 'CAT II', low: 'CAT III' }
export const STATUSES: Status[] = ['not_reviewed', 'open', 'not_a_finding', 'not_applicable']
export const SEVERITIES: Severity[] = ['high', 'medium', 'low']

const FIELD_LABEL: Record<string, string> = {
  severity: 'Severity', title: 'Title', discussion: 'Discussion', checkText: 'Check text', fixText: 'Fix text',
}
export const fieldLabel = (f: string) => FIELD_LABEL[f] ?? f

export function timeAgo(date: string | Date, now: Date = new Date()): string {
  const s = Math.max(0, Math.round((now.getTime() - new Date(date).getTime()) / 1000))
  if (s < 60) return 'just now'
  const units: [number, string][] = [[86400, 'day'], [3600, 'hour'], [60, 'minute']]
  for (const [size, name] of units) {
    if (s >= size) {
      const n = Math.floor(s / size)
      return `${n} ${name}${n === 1 ? '' : 's'} ago`
    }
  }
  return 'just now'
}

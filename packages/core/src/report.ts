import type { RegressionCause } from './regression'
import type { Severity, Status } from './types'

/** One day of a checklist in a leader's words: settled (met or does not apply), needs work (open), not yet assessed. */
export interface DayCounts { day: string; settled: number; needsWork: number; notAssessed: number; seriousOpen: number }
export interface Report {
  asOf: string; total: number; current: DayCounts
  /** One point per month, or per week when the period is under 100 days. */
  series: DayCounts[]
  moved: { newlySettled: number; fixesMerged: number; regressed: number; regressedBy: Partial<Record<RegressionCause, number>> }
  ages: { band: 'under_30' | '30_to_90' | 'over_90'; count: number; serious: number }[]
  evidence: { code: number; document: number; none: number }
  overdueReviews: number; oldestSeriousOpenDays: number | null
  decisions: { groupId: string; title: string; reason: string }[]
  scopeNotes: { day: string; text: string }[]
  forecast: { month: string } | { flatOrRising: true } | null
  upcoming: { overdue: number; months: { month: string; due: number; sameDayCluster: number }[]; heaviest: string | null; reviewDaysEstimate: number | null; nextRelease: { around: string; typicalChanges: number } | null }
}

const DAY_MS = 86_400_000
const dayOf = (t: number | string) => new Date(t).toISOString().slice(0, 10)
const monthOf = (iso: string) => iso.slice(0, 7)
/** The month `n` months after `month` ("2026-11" + 3 is "2027-02"). */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return d.toISOString().slice(0, 7)
}

/**
 * The counts at the end of each day from `from` to `to`, rebuilt by replaying status changes. Every
 * item starts as not assessed; changes before `from` set where the period starts.
 */
export function rebuildDailyCounts(items: { groupId: string; severity: Severity }[], events: { groupId: string; at: string; to: Status }[], from: string, to: string): DayCounts[] {
  const severity = new Map(items.map((i) => [i.groupId, i.severity]))
  const status = new Map<string, Status>(items.map((i) => [i.groupId, 'not_reviewed']))
  const sorted = events.filter((e) => status.has(e.groupId)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const out: DayCounts[] = []
  let next = 0
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
    const endOfDay = t + DAY_MS
    while (next < sorted.length && Date.parse(sorted[next]!.at) < endOfDay) { status.set(sorted[next]!.groupId, sorted[next]!.to); next++ }
    const c: DayCounts = { day: dayOf(t), settled: 0, needsWork: 0, notAssessed: 0, seriousOpen: 0 }
    for (const [g, s] of status) {
      if (s === 'open') { c.needsWork++; if (severity.get(g) === 'high') c.seriousOpen++ } else if (s === 'not_reviewed') c.notAssessed++
      else c.settled++
    }
    out.push(c)
  }
  return out
}

/** Picks the points a chart shows: the last day of each month, or every seventh day back from the end when the period is under 100 days. */
export function bucketSeries(days: DayCounts[], period: { from: string; to: string }): DayCounts[] {
  const inPeriod = days.filter((d) => d.day >= period.from && d.day <= period.to)
  if (inPeriod.length === 0) return []
  const span = (Date.parse(period.to) - Date.parse(period.from)) / DAY_MS + 1
  if (span < 100) return inPeriod.filter((_, i) => (inPeriod.length - 1 - i) % 7 === 0)
  const last = new Map<string, DayCounts>()
  for (const d of inPeriod) last.set(monthOf(d.day), d)
  return [...last.values()]
}

/**
 * When the open count would reach zero at the average pace of the last three months. Takes monthly
 * points. Null without three months of history or with nothing left to clear.
 */
export function forecast(series: DayCounts[]): Report['forecast'] {
  if (series.length < 4) return null
  const recent = series.slice(-4)
  const now = recent[3]!
  if (now.needsWork === 0) return null
  const pace = (recent[0]!.needsWork - now.needsWork) / 3
  if (pace <= 0) return { flatOrRising: true }
  return { month: addMonths(monthOf(now.day), Math.ceil(now.needsWork / pace)) }
}

/** How many answers come due for another look in each of the next `months` calendar months. Answers already past due are not in any month. */
export function upcomingReviews(items: { groupId: string; reviewDueAt: string | null; reviewedAt: string | null }[], now: string, months = 6): Report['upcoming']['months'] {
  const first = monthOf(new Date(now).toISOString())
  return Array.from({ length: months }, (_, n) => {
    const month = addMonths(first, n)
    const due = items.filter((i) => i.reviewDueAt && Date.parse(i.reviewDueAt) >= Date.parse(now) && monthOf(new Date(i.reviewDueAt).toISOString()) === month)
    const sameDay = new Map<string, number>()
    for (const i of due) {
      const key = i.reviewedAt ? dayOf(i.reviewedAt) : `alone-${i.groupId}`
      sameDay.set(key, (sameDay.get(key) ?? 0) + 1)
    }
    return { month, due: due.length, sameDayCluster: Math.max(0, ...sameDay.values()) }
  })
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2
}

/** Roughly when the next release is due: the last release plus the usual gap between releases. Null with fewer than two releases. */
export function estimateNextRelease(releaseDates: string[], changeCounts: number[]): Report['upcoming']['nextRelease'] {
  const dates = releaseDates.map((d) => Date.parse(d)).filter((t) => !Number.isNaN(t)).sort((a, b) => a - b)
  if (dates.length < 2) return null
  const gaps = dates.slice(1).map((t, i) => (t - dates[i]!) / DAY_MS)
  const typicalChanges = changeCounts.length ? Math.round(changeCounts.reduce((a, b) => a + b, 0) / changeCounts.length) : 0
  return { around: dayOf(dates.at(-1)! + Math.round(median(gaps)) * DAY_MS), typicalChanges }
}

/**
 * Evens out a heavy month: answers over `maxPerMonth` are given an earlier due date in the nearest
 * earlier month that has room. A date only ever moves earlier, never before `now`.
 */
export function spreadReviews(items: { groupId: string; reviewDueAt: string }[], now: string, maxPerMonth: number): { groupId: string; newDueAt: string }[] {
  const nowMs = Date.parse(now)
  const firstMonth = monthOf(new Date(now).toISOString())
  const future = items.filter((i) => Date.parse(i.reviewDueAt) >= nowMs).sort((a, b) => Date.parse(a.reviewDueAt) - Date.parse(b.reviewDueAt))
  const load = new Map<string, number>()
  for (const i of future) load.set(monthOf(new Date(i.reviewDueAt).toISOString()), (load.get(monthOf(new Date(i.reviewDueAt).toISOString())) ?? 0) + 1)
  const moves: { groupId: string; newDueAt: string }[] = []
  for (const month of [...load.keys()].sort()) {
    const here = future.filter((i) => monthOf(new Date(i.reviewDueAt).toISOString()) === month)
    // The earliest-due answers of the month are the ones moved: they lose the least time.
    for (const item of here) {
      if ((load.get(month) ?? 0) <= maxPerMonth) break
      let target: string | null = null
      for (let m = addMonths(month, -1); m >= firstMonth; m = addMonths(m, -1)) {
        if ((load.get(m) ?? 0) < maxPerMonth) { target = m; break }
      }
      if (!target) break
      const due = new Date(item.reviewDueAt)
      const lastDay = new Date(Date.UTC(Number(target.slice(0, 4)), Number(target.slice(5, 7)), 0)).getUTCDate()
      const moved = Date.UTC(Number(target.slice(0, 4)), Number(target.slice(5, 7)) - 1, Math.min(due.getUTCDate(), lastDay), due.getUTCHours(), due.getUTCMinutes())
      const newDue = Math.max(moved, nowMs)
      if (monthOf(new Date(newDue).toISOString()) !== target) continue
      moves.push({ groupId: item.groupId, newDueAt: new Date(newDue).toISOString() })
      load.set(month, (load.get(month) ?? 0) - 1)
      load.set(target, (load.get(target) ?? 0) + 1)
    }
  }
  return moves
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** "2027-06" as "June 2027". */
export const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`

/**
 * The two sentences at the top of a report. They are templates filled from the same numbers as the
 * charts, never model output, so they cannot disagree with what is drawn.
 */
export function headline(r: Pick<Report, 'total' | 'current' | 'forecast'>): { standing: string; outlook: string } {
  const { settled, needsWork, notAssessed, seriousOpen } = r.current
  let standing: string
  if (settled === r.total) standing = `All ${r.total} security requirements are settled.`
  else {
    const work = needsWork === 0 ? 'None need work' : `${needsWork} ${needsWork === 1 ? 'needs' : 'need'} work${seriousOpen ? `, including ${seriousOpen} of the most serious kind` : ''}`
    const rest = notAssessed === 0 ? 'all have been assessed' : `${notAssessed} ${notAssessed === 1 ? 'has' : 'have'} not been assessed yet`
    standing = `${settled} of the ${r.total} security requirements ${settled === 1 ? 'is' : 'are'} settled. ${work}, and ${rest}.`
  }
  const pace = !r.forecast ? (needsWork ? 'There is not enough history yet to say how fast the ones that need work are being cleared.' : '')
    : 'month' in r.forecast ? `At the pace of the last three months, the ones that need work would be cleared about ${monthName(r.forecast.month)}.`
      : 'The number that needs work has not fallen over the last three months.'
  const unassessed = notAssessed ? `The ${notAssessed} not yet assessed ${notAssessed === 1 ? 'needs' : 'need'} a scan or a reviewer's answer before anyone can say where ${notAssessed === 1 ? 'it stands' : 'they stand'}.` : ''
  return { standing, outlook: [pace, unassessed].filter(Boolean).join(' ') }
}

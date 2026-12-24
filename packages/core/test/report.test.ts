import { expect, test } from 'vitest'
import { bucketSeries, estimateNextRelease, forecast, headline, rebuildDailyCounts, spreadReviews, upcomingReviews, type DayCounts, type Report } from '../src/report'

const day = (n: number) => `2026-03-${String(n).padStart(2, '0')}`
const at = (n: number) => `${day(n)}T12:00:00.000Z`
const counts = (dayStr: string, needsWork: number, over: Partial<DayCounts> = {}): DayCounts => ({ day: dayStr, settled: 0, needsWork, notAssessed: 0, seriousOpen: 0, ...over })

test('replaying events: Open on day 3 and Not a finding on day 9 is needs work on days 3 to 8 and settled from day 9', () => {
  const days = rebuildDailyCounts([{ groupId: 'V-1', severity: 'medium' }], [{ groupId: 'V-1', at: at(3), to: 'open' }, { groupId: 'V-1', at: at(9), to: 'not_a_finding' }], day(1), day(10))
  expect(days).toHaveLength(10)
  expect(days.map((d) => d.needsWork)).toEqual([0, 0, 1, 1, 1, 1, 1, 1, 0, 0])
  expect(days.map((d) => d.settled)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1])
  expect(days.map((d) => d.notAssessed)).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 0])
  expect(days[0]!.day).toBe(day(1))
})

test('Not applicable counts as settled, events before the period set the starting state, and only the most serious count as serious', () => {
  const items = [{ groupId: 'V-1', severity: 'high' as const }, { groupId: 'V-2', severity: 'low' as const }, { groupId: 'V-3', severity: 'medium' as const }]
  const events = [{ groupId: 'V-1', at: '2026-02-20T00:00:00Z', to: 'open' as const }, { groupId: 'V-2', at: '2026-02-21T00:00:00Z', to: 'open' as const }, { groupId: 'V-3', at: at(2), to: 'not_applicable' as const }]
  const days = rebuildDailyCounts(items, events, day(1), day(2))
  expect(days[0]).toEqual({ day: day(1), settled: 0, needsWork: 2, notAssessed: 1, seriousOpen: 1 })
  expect(days[1]).toEqual({ day: day(2), settled: 1, needsWork: 2, notAssessed: 0, seriousOpen: 1 })
})

const everyDay = (from: string, to: string) => {
  const out: DayCounts[] = []
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) out.push(counts(new Date(t).toISOString().slice(0, 10), 1))
  return out
}

test('a calendar year is twelve points, the last day of each month', () => {
  const s = bucketSeries(everyDay('2026-01-01', '2026-12-31'), { from: '2026-01-01', to: '2026-12-31' })
  expect(s.map((d) => d.day)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31'])
})

test('a period under 100 days is weekly points ending on its last day', () => {
  const s = bucketSeries(everyDay('2026-01-01', '2026-03-31'), { from: '2026-01-01', to: '2026-03-31' })
  expect(s.at(-1)!.day).toBe('2026-03-31')
  expect(s.at(-2)!.day).toBe('2026-03-24')
  expect(s).toHaveLength(13)
})

test('a month still in progress is shown as of its latest day', () => {
  const s = bucketSeries(everyDay('2026-01-01', '2026-06-10'), { from: '2026-01-01', to: '2026-06-10' })
  expect(s.at(-1)!.day).toBe('2026-06-10')
  expect(s).toHaveLength(6)
})

test('no forecast with under three months of history', () => {
  expect(forecast([counts('2026-01-31', 41), counts('2026-02-28', 36), counts('2026-03-31', 29)])).toBeNull()
})

test('a count that did not fall is reported as flat or rising', () => {
  expect(forecast([counts('2026-01-31', 20), counts('2026-02-28', 22), counts('2026-03-31', 21), counts('2026-04-30', 20)])).toEqual({ flatOrRising: true })
})

test('falling 41, 36, 29, 23 is a pace of 6 a month, which reaches zero four months later', () => {
  expect(forecast([counts('2026-11-30', 41), counts('2026-12-31', 36), counts('2027-01-31', 29), counts('2027-02-28', 23)])).toEqual({ month: '2027-06' })
})

test('nothing left to clear needs no forecast', () => {
  expect(forecast([counts('2026-01-31', 3), counts('2026-02-28', 2), counts('2026-03-31', 1), counts('2026-04-30', 0)])).toBeNull()
})

test('upcoming reviews are counted per month for the next six months, with the largest group answered on one day', () => {
  const items = [
    { groupId: 'V-1', reviewDueAt: '2026-04-10T00:00:00Z', reviewedAt: '2026-01-10T09:00:00Z' },
    { groupId: 'V-2', reviewDueAt: '2026-04-10T00:00:00Z', reviewedAt: '2026-01-10T15:00:00Z' },
    { groupId: 'V-3', reviewDueAt: '2026-04-25T00:00:00Z', reviewedAt: '2026-01-25T09:00:00Z' },
    { groupId: 'V-4', reviewDueAt: '2026-06-01T00:00:00Z', reviewedAt: null },
    { groupId: 'V-5', reviewDueAt: null, reviewedAt: '2026-01-10T09:00:00Z' },
    { groupId: 'V-6', reviewDueAt: '2026-03-01T00:00:00Z', reviewedAt: '2025-12-01T09:00:00Z' },
    { groupId: 'V-7', reviewDueAt: '2026-10-01T00:00:00Z', reviewedAt: '2026-07-01T09:00:00Z' },
  ]
  const months = upcomingReviews(items, '2026-03-15T00:00:00Z')
  expect(months.map((m) => m.month)).toEqual(['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'])
  expect(months.map((m) => m.due)).toEqual([0, 3, 0, 1, 0, 0])
  expect(months[1]!.sameDayCluster).toBe(2)
  expect(months[3]!.sameDayCluster).toBe(1)
})

test('the next release is estimated from the usual gap, with the usual number of changed requirements', () => {
  expect(estimateNextRelease(['2026-01-25', '2026-04-25', '2026-07-25'], [10, 15])).toEqual({ around: '2026-10-24', typicalChanges: 13 })
  expect(estimateNextRelease(['2026-01-25'], [])).toBeNull()
  expect(estimateNextRelease(['2026-01-25', '2026-04-25'], [])).toEqual({ around: '2026-07-24', typicalChanges: 0 })
})

test('spreading reviews moves the excess of a heavy month earlier, never later and never into the past', () => {
  const now = '2026-03-15T00:00:00Z'
  const items = [
    ...[1, 2, 3, 4, 5].map((n) => ({ groupId: `V-${n}`, reviewDueAt: `2026-06-${10 + n}T00:00:00Z` })),
    { groupId: 'V-8', reviewDueAt: '2026-04-05T00:00:00Z' },
    { groupId: 'V-9', reviewDueAt: '2026-05-05T00:00:00Z' },
  ]
  const moves = spreadReviews(items, now, 2)
  expect(moves).toHaveLength(3)
  for (const m of moves) {
    const before = items.find((i) => i.groupId === m.groupId)!.reviewDueAt
    expect(Date.parse(m.newDueAt)).toBeLessThan(Date.parse(before))
    expect(Date.parse(m.newDueAt)).toBeGreaterThanOrEqual(Date.parse(now))
    expect(m.groupId).toMatch(/^V-[1-5]$/)
  }
  // After the moves no month from now to June holds more than two.
  const final = items.map((i) => moves.find((m) => m.groupId === i.groupId)?.newDueAt ?? i.reviewDueAt)
  const perMonth = new Map<string, number>()
  for (const d of final) perMonth.set(d.slice(0, 7), (perMonth.get(d.slice(0, 7)) ?? 0) + 1)
  expect(Math.max(...perMonth.values())).toBeLessThanOrEqual(2)
})

test('spreading leaves months at or under the limit untouched', () => {
  expect(spreadReviews([{ groupId: 'V-1', reviewDueAt: '2026-06-11T00:00:00Z' }, { groupId: 'V-2', reviewDueAt: '2026-06-12T00:00:00Z' }], '2026-03-15T00:00:00Z', 2)).toEqual([])
})

test('spreading moves nothing when the earlier months are full too', () => {
  const items = [1, 2, 3].map((n) => ({ groupId: `V-${n}`, reviewDueAt: `2026-03-2${n}T00:00:00Z` }))
  expect(spreadReviews(items, '2026-03-15T00:00:00Z', 2)).toEqual([])
})

const report = (current: Partial<DayCounts>, total: number, f: Report['forecast'] = null) => ({ total, current: { day: '2026-12-01', settled: 0, needsWork: 0, notAssessed: 0, seriousOpen: 0, ...current }, forecast: f }) as Report

test('the standing sentence states the three counts in plain words', () => {
  expect(headline(report({ settled: 219, needsWork: 23, seriousOpen: 4, notAssessed: 44 }, 286)).standing)
    .toBe('219 of the 286 security requirements are settled. 23 need work, including 4 of the most serious kind, and 44 have not been assessed yet.')
})

test('with nothing needing work the sentence says so and has no "including" clause', () => {
  const s = headline(report({ settled: 280, notAssessed: 6 }, 286)).standing
  expect(s).toBe('280 of the 286 security requirements are settled. None need work, and 6 have not been assessed yet.')
  expect(headline(report({ settled: 286 }, 286)).standing).toBe('All 286 security requirements are settled.')
  expect(headline(report({ settled: 1, needsWork: 1, notAssessed: 0 }, 2)).standing).toBe('1 of the 2 security requirements is settled. 1 needs work, and all have been assessed.')
})

test('the outlook sentence names a month, never a date, or says the count is not falling', () => {
  expect(headline(report({ needsWork: 23 }, 286, { month: '2027-06' })).outlook).toContain('about June 2027')
  expect(headline(report({ needsWork: 23 }, 286, { flatOrRising: true })).outlook).toContain('has not fallen')
  expect(headline(report({ needsWork: 23, notAssessed: 44 }, 286)).outlook).toContain('44 not yet assessed')
})

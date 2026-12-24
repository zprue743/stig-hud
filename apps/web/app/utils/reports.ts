import type { DayCounts, RegressionCause, Report } from '@astra/core'

export interface RepositoryRow { repositoryId: string; checklistId: string | null; fullPath: string; teamId: string; teamName: string; total: number; settled: number; needsWork: number; notAssessed: number; seriousOpen: number; trend: 'better' | 'worse' | 'same' | 'new' }
export type BuiltReport = Report & { period: { from: string; to: string }; days: DayCounts[]; repositories: RepositoryRow[]; plansDue: Record<string, number>; peakNeedsWork: number; startSettled: number }
export interface ReportResponse { report: BuiltReport; headline: { standing: string; outlook: string } }

export type PeriodChoice = 'quarter' | 'year' | 'custom'
/** The first day of the period, given today as `YYYY-MM-DD`. */
export function periodStart(choice: PeriodChoice, today: string, customFrom: string): string {
  if (choice === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(customFrom)) return customFrom
  if (choice === 'quarter') return `${today.slice(0, 4)}-${String(Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`
  return `${today.slice(0, 4)}-01-01`
}

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const shortMonth = (month: string) => SHORT[Number(month.slice(5, 7)) - 1]!
export const longMonth = (month: string) => LONG[Number(month.slice(5, 7)) - 1]!
export const longDay = (day: string) => `${Number(day.slice(8, 10))} ${LONG[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`
/** True when the series has a point a week rather than one a month. */
export const isWeekly = (p: { from: string; to: string }) => (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 + 1 < 100
/** The label under a column, and the fuller one for the hover details and the table. */
export function pointLabels(day: string, weekly: boolean): { label: string; full: string } {
  if (weekly) return { label: `${Number(day.slice(8, 10))} ${shortMonth(day)}`, full: `Week ending ${longDay(day)}` }
  return { label: shortMonth(day), full: `${longMonth(day)} ${day.slice(0, 4)}` }
}
export const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0)

/** The causes of section 8.1 in words a leader can read. */
export const CAUSE_PLAIN: Record<RegressionCause, string> = {
  code_changed: 'A change in our own code', dependency_or_config_changed: 'A dependency or configuration update', stig_changed: 'DISA changed the requirement',
  profile_changed: 'The description of the system changed', nothing_relevant_changed: 'Nothing relevant changed: the two reviews disagree',
}
export const TREND_WORDS: Record<RepositoryRow['trend'], string> = { better: 'Improving', worse: 'Slipping', same: 'No change', new: 'New this period' }
export const AGE_LABEL = { under_30: 'Under 30 days', '30_to_90': '30 to 90 days', over_90: 'Over 90 days' } as const

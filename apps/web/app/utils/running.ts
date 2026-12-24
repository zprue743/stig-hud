import { fixOpening, fixWorking, type FixSummary } from './fixes'
import { PHASE_LABEL, scanActive, scopeLabel, type ScanRow } from './scans'

export type StepState = 'done' | 'current' | 'pending' | 'stopped'

/** One piece of running work as every live indicator shows it. */
export interface Live {
  /** What is happening, in a few words. */
  label: string
  /** The newest detail, such as the file being read. Empty when there is none. */
  doing: string
  /** How many rules of how many, once both are known. */
  done: number | null
  total: number | null
  startedAt: string
}
export type RunningScan = Pick<ScanRow, 'id' | 'repositoryId' | 'state' | 'phase' | 'scope' | 'counters' | 'createdAt'>
export interface RunningItem extends Live { key: string; kind: 'scan' | 'fix'; repositoryId: string; href: string; title: string; /** The rules it covers, or null for all of them. */ groupIds: string[] | null }

/** The live state of a scan, or null when it is not running. */
export function scanLive(s: Pick<ScanRow, 'state' | 'phase' | 'counters' | 'createdAt'>): Live | null {
  if (!scanActive(s.state)) return null
  if (s.state === 'queued') return { label: 'Waiting to start', doing: '', done: null, total: null, startedAt: s.createdAt }
  // In the second half the answers are checked one by one, so the count starts again.
  const checking = s.phase === 'verify' || s.phase === 'record'
  const total = s.phase === 'assess' || checking ? (s.counters.planned || null) : null
  const done = checking ? (s.counters.assessed ?? 0) : (s.counters.answered ?? s.counters.assessed ?? 0)
  return { label: s.phase ? (PHASE_LABEL[s.phase] ?? 'Running') : 'Getting the code', doing: '', done: total === null ? null : Math.min(done, total), total, startedAt: s.createdAt }
}

/** The live state of a fix, or null when nothing is being done on it. */
export function fixLive(f: Pick<FixSummary, 'state' | 'prNumber' | 'requestName' | 'progress' | 'updatedAt'>): Live | null {
  const opening = fixOpening(f)
  if (!opening && !fixWorking(f.state)) return null
  const p = f.progress
  const base = { doing: '', done: null, total: null, startedAt: p?.startedAt ?? f.updatedAt }
  if (opening) return { ...base, label: `Opening the ${f.requestName}` }
  if (p?.step === 'queued') return { ...base, label: f.state === 'verifying' ? 'Re-check waiting to start' : 'Waiting to start' }
  if (p?.step === 'fetch') return { ...base, label: 'Getting the code' }
  if (f.state === 'drafting') return { ...base, label: 'Drafting the change', doing: p?.doing ?? '' }
  return { ...base, label: 'Re-checking the change', doing: p?.doing ?? '', done: p?.planned ? (p.answered ?? 0) : null, total: p?.planned || null }
}

/** Everything that is running, with where to follow it. */
export function runningItems(r: { scans: RunningScan[]; fixes: FixSummary[] }): RunningItem[] {
  const scans = r.scans.flatMap((s): RunningItem[] => {
    const live = scanLive(s)
    return live ? [{ ...live, key: `scan-${s.id}`, kind: 'scan', repositoryId: s.repositoryId, href: `/repos/${s.repositoryId}/scans/${s.id}`, title: `Scan: ${scopeLabel(s.scope).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`, groupIds: s.scope.kind === 'rules' ? (s.scope.groupIds ?? []) : null }] : []
  })
  const fixes = r.fixes.flatMap((f): RunningItem[] => {
    const live = fixLive(f)
    return live ? [{ ...live, key: `fix-${f.id}`, kind: 'fix', repositoryId: f.repositoryId, href: `/repos/${f.repositoryId}/fixes/${f.id}`, title: f.title, groupIds: f.groupIds }] : []
  })
  return [...scans, ...fixes]
}

/** Whole percent done, or null while the amount of work is not known. */
export const livePercent = (l: Pick<Live, 'done' | 'total'>): number | null => (l.total ? Math.round(100 * (l.done ?? 0) / l.total) : null)

/** Time since the work started: "45 s", "2 min 10 s", "1 h 5 min". */
export function elapsed(startedAt: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000))
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
}

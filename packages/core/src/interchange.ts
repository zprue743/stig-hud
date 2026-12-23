import type { ItemState, ParsedRule, Severity, Status } from './types'
import { exportCkl, parseCkl } from './ckl'
import { exportCklb, parseCklb } from './cklb'

export interface TargetInfo { hostName: string; fqdn: string; role: string; comments: string }
export interface ChecklistDoc {
  benchmarkTitle: string
  version: number
  release: number
  releaseDate?: string | null
  target: TargetInfo
  rules: ParsedRule[]
  items: ItemState[]
}
/** One STIG read from a checklist file. */
export interface ParsedChecklist {
  format: 'cklb' | 'ckl'
  benchmarkTitle: string
  version: number | null
  release: number | null
  target: TargetInfo
  items: ItemState[]
  /** The rule ID the file gives for each group ID, when it gives one. A different revision means the rule text may differ. */
  ruleIds: Record<string, string>
}
export interface ImportPreview {
  changes: { groupId: string; from: ItemState; to: ItemState }[]
  unmatched: string[]
  versionMismatch: boolean
}
export class ChecklistFormatError extends Error {
  constructor(message: string) { super(message); this.name = 'ChecklistFormatError' }
}

export const EMPTY_TARGET: TargetInfo = { hostName: '', fqdn: '', role: 'None', comments: '' }

/** Status names of spec section 10: ours, STIG Viewer 3 (CKLB) and STIG Viewer 2 (CKL). */
export const CKL_STATUS: Record<Status, string> = { not_reviewed: 'Not_Reviewed', open: 'Open', not_a_finding: 'NotAFinding', not_applicable: 'Not_Applicable' }

export function statusFromFile(v: unknown): Status {
  const s = String(v ?? '').toLowerCase().replace(/[^a-z]/g, '')
  if (s === 'open') return 'open'
  if (s === 'notafinding') return 'not_a_finding'
  if (s === 'notapplicable') return 'not_applicable'
  return 'not_reviewed'
}
export function severityFromFile(v: unknown): Severity | null {
  const s = String(v ?? '').trim().toLowerCase()
  return s === 'high' || s === 'medium' || s === 'low' ? s : null
}
/** Files written on Windows carry CRLF, and XML parsers fold it to LF. Fold it everywhere so both formats agree. */
export const lf = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/\r\n?/g, '\n')

export function parseReleaseInfo(info: unknown): number | null {
  const m = /Release:\s*(\d+)/i.exec(String(info ?? ''))
  return m ? Number(m[1]) : null
}
export function releaseInfo(doc: Pick<ChecklistDoc, 'release' | 'releaseDate'>): string {
  return doc.releaseDate ? `Release: ${doc.release} Benchmark Date: ${doc.releaseDate}` : `Release: ${doc.release}`
}
export const intOrNull = (v: unknown): number | null => (/^\d+$/.test(String(v ?? '').trim()) ? Number(String(v).trim()) : null)

/** Every STIG in the file. A CKLB can hold several; a CKL usually holds one. */
export function parseChecklistStigs(text: string): ParsedChecklist[] {
  const t = text.replace(/^\uFEFF/, '').trimStart()
  let out: ParsedChecklist[]
  if (t.startsWith('{')) out = parseCklb(t)
  else if (t.startsWith('<')) out = parseCkl(t)
  else throw new ChecklistFormatError('This is not a checklist file. ASTRA reads .ckl files from STIG Viewer 2 and .cklb files from STIG Viewer 3.')
  if (out.length === 0) throw new ChecklistFormatError('The checklist file holds no STIG.')
  return out
}

/** The first STIG in the file. */
export function parseChecklistFile(text: string): ParsedChecklist {
  return parseChecklistStigs(text)[0]!
}

const same = (a: ItemState, b: ItemState) =>
  a.status === b.status && a.findingDetails === b.findingDetails && a.comments === b.comments
  && a.severityOverride === b.severityOverride && a.overrideJustification === b.overrideJustification

/** What applying the file would change. Matching is by group ID. */
export function previewImport(current: ItemState[], incoming: ParsedChecklist, currentVersion: { version: number; release: number }): ImportPreview {
  const byId = new Map(current.map((i) => [i.groupId, i]))
  const preview: ImportPreview = {
    changes: [],
    unmatched: [],
    versionMismatch: incoming.version !== null && incoming.release !== null
      && (incoming.version !== currentVersion.version || incoming.release !== currentVersion.release),
  }
  for (const inc of incoming.items) {
    const cur = byId.get(inc.groupId)
    if (!cur) preview.unmatched.push(inc.groupId)
    else if (!same(cur, inc)) preview.changes.push({ groupId: inc.groupId, from: cur, to: { ...inc, needsRereview: cur.needsRereview } })
  }
  return preview
}

export { exportCkl, exportCklb }

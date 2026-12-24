import { strToU8, zipSync } from 'fflate'
import { csvCell } from './csv'
import type { ChecklistDoc } from './interchange'
import type { Marking } from './marking'
import type { Severity } from './types'

/** The fields of a Plan of Action and Milestones that a scan cannot know. A person fills them in on an Open item. */
export interface PoamPlan { scheduledCompletion: string | null; milestones: { text: string; due: string }[]; mitigations: string; resources: string; pointOfContact: string }
export interface PoamRow {
  item: number; description: string; securityChecks: string; cci: string[]; rawSeverity: 'I' | 'II' | 'III'; source: string; status: 'Ongoing'
  scheduledCompletion: string; milestones: string; mitigations: string; resources: string; pointOfContact: string; comments: string; openedOn: string
}
export interface PoamDefaults { I: number; II: number; III: number }
export const POAM_DEFAULT_DAYS: PoamDefaults = { I: 30, II: 90, III: 180 }

const CAT: Record<Severity, 'I' | 'II' | 'III'> = { high: 'I', medium: 'II', low: 'III' }
const RANK = { I: 0, II: 1, III: 2 }
const plusDays = (day: string, n: number) => new Date(Date.parse(`${day.slice(0, 10)}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/**
 * One row per Open item, the most serious first and then the longest open. `firstOpened` gives the
 * day each item became Open; an item without a planned date gets that day plus the default for its category.
 */
export function buildPoam(doc: ChecklistDoc, plans: Record<string, PoamPlan>, opts: { defaults: PoamDefaults; firstOpened: Record<string, string>; source: string; today?: string }): PoamRow[] {
  const ruleOf = new Map(doc.rules.map((r) => [r.groupId, r]))
  const rows: PoamRow[] = []
  for (const it of doc.items) {
    const rule = ruleOf.get(it.groupId)
    if (it.status !== 'open' || !rule) continue
    const plan = plans[it.groupId]
    const cat = CAT[it.severityOverride ?? rule.severity]
    const openedOn = (opts.firstOpened[it.groupId] ?? opts.today ?? new Date().toISOString()).slice(0, 10)
    const comments: string[] = []
    if (it.severityOverride && it.severityOverride !== rule.severity) {
      comments.push(`Severity changed from CAT ${CAT[rule.severity]} as published to CAT ${cat}${it.overrideJustification ? `: ${it.overrideJustification}` : '.'}`)
    }
    if (!plan?.scheduledCompletion) comments.push(`The scheduled completion date is a default: ${opts.defaults[cat]} days after the finding was opened for CAT ${cat}. No date has been planned yet.`)
    rows.push({
      item: 0, description: [rule.title, it.findingDetails.trim()].filter(Boolean).join('\n\n'), securityChecks: `${rule.stigId} / ${rule.ruleId} / ${rule.groupId}`, cci: rule.ccis,
      rawSeverity: cat, source: opts.source, status: 'Ongoing', scheduledCompletion: plan?.scheduledCompletion ?? plusDays(openedOn, opts.defaults[cat]),
      milestones: (plan?.milestones ?? []).map((m, i) => `${i + 1}. ${m.text}${m.due ? ` (${m.due})` : ''}`).join('\n'),
      mitigations: plan?.mitigations ?? '', resources: plan?.resources ?? '', pointOfContact: plan?.pointOfContact ?? '', comments: comments.join(' '), openedOn,
    })
  }
  rows.sort((a, b) => RANK[a.rawSeverity] - RANK[b.rawSeverity] || a.openedOn.localeCompare(b.openedOn) || a.securityChecks.localeCompare(b.securityChecks))
  return rows.map((r, i) => ({ ...r, item: i + 1 }))
}

/**
 * The columns, in order. The names follow the general shape of an eMASS POA&M and are to be matched
 * to the template in use before the layout is called final: change them here and nowhere else.
 */
export const POAM_COLUMNS: { header: string; width: number; value: (r: PoamRow) => string | number }[] = [
  { header: 'POA&M Item ID', width: 9, value: (r) => r.item },
  { header: 'Control Vulnerability Description', width: 60, value: (r) => r.description },
  { header: 'Security Checks', width: 34, value: (r) => r.securityChecks },
  { header: 'CCI', width: 14, value: (r) => r.cci.join('\n') },
  { header: 'Raw Severity', width: 9, value: (r) => r.rawSeverity },
  { header: 'Source Identifying Vulnerability', width: 24, value: (r) => r.source },
  { header: 'Status', width: 10, value: (r) => r.status },
  { header: 'Scheduled Completion Date', width: 14, value: (r) => r.scheduledCompletion },
  { header: 'Milestone with Completion Dates', width: 40, value: (r) => r.milestones },
  { header: 'Mitigations', width: 36, value: (r) => r.mitigations },
  { header: 'Resources Required', width: 22, value: (r) => r.resources },
  { header: 'Office/Org and Point of Contact', width: 22, value: (r) => r.pointOfContact },
  { header: 'Comments', width: 44, value: (r) => r.comments },
]
const marked = (m: Marking) => (m.position === 'off' ? '' : m.text)

/** The POA&M as CSV, with the marking text on the first and last line when a marking is set. */
export function poamToCsv(rows: PoamRow[], marking: Marking): string {
  const mark = marked(marking)
  const lines = [POAM_COLUMNS.map((c) => csvCell(c.header)).join(','), ...rows.map((r) => POAM_COLUMNS.map((c) => csvCell(c.value(r))).join(','))]
  return [...(mark ? [csvCell(mark)] : []), ...lines, ...(mark ? [csvCell(mark)] : [])].join('\n') + '\n'
}

// A small workbook writer: text cells only, which is all a POA&M needs. Text cells are never run as formulas.
const xml = (s: string | number) => String(s).replace(/[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const colName = (i: number) => String.fromCharCode(65 + i)
const cell = (col: number, row: number, value: string | number, style: number) => `<c r="${colName(col)}${row}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${xml(value)}</t></is></c>`
function sheetXml(rows: PoamRow[], mark: string): string {
  const out: string[] = []
  let n = 1
  if (mark) out.push(`<row r="${n}">${cell(0, n++, mark, 1)}</row>`)
  out.push(`<row r="${n}">${POAM_COLUMNS.map((c, i) => cell(i, n, c.header, 1)).join('')}</row>`)
  n++
  for (const r of rows) { out.push(`<row r="${n}">${POAM_COLUMNS.map((c, i) => cell(i, n, c.value(r), 2)).join('')}</row>`); n++ }
  if (mark) out.push(`<row r="${n}">${cell(0, n, mark, 1)}</row>`)
  const cols = POAM_COLUMNS.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${cols}</cols><sheetData>${out.join('')}</sheetData></worksheet>`
}
/** Sheet names may not hold \ / ? * [ ] : and are at most 31 characters; two sheets may not share a name. */
function sheetNames(names: string[]): string[] {
  const used = new Set<string>()
  return names.map((raw) => {
    const clean = raw.replace(/[\\/?*[\]:]/g, '-').replace(/^'+|'+$/g, '').trim() || 'Sheet'
    let name = clean.slice(0, 31)
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${clean.slice(0, 31 - String(i).length - 1)} ${i}`
    used.add(name.toLowerCase())
    return name
  })
}
export interface PoamSheet { name: string; rows: PoamRow[] }

/** A workbook with one sheet per entry. A team export passes a combined sheet first, then one per repository. */
export async function poamWorkbook(sheets: PoamSheet[], marking: Marking): Promise<Uint8Array> {
  const mark = marked(marking)
  const names = sheetNames(sheets.map((s) => s.name))
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
    '_rels/.rels': strToU8(`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${xml(n).replace(/"/g, '&quot;')}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    // Style 1 is bold (marking and header); style 2 wraps long text and aligns it to the top.
    'xl/styles.xml': strToU8(`${head}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`),
  }
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s.rows, mark)) })
  return zipSync(files)
}
export const poamToXlsx = (rows: PoamRow[], marking: Marking): Promise<Uint8Array> => poamWorkbook([{ name: 'POA&M', rows }], marking)

import { strFromU8, unzipSync } from 'fflate'
import { expect, test } from 'vitest'
import type { ChecklistDoc } from '../src/interchange'
import { resolveMarking } from '../src/marking'
import { POAM_COLUMNS, buildPoam, poamToCsv, poamToXlsx, poamWorkbook, type PoamPlan } from '../src/poam'
import type { ItemState, ParsedRule, Severity, Status } from '../src/types'

const rule = (n: number, severity: Severity): ParsedRule => ({
  groupId: `V-${n}`, ruleId: `SV-${n}r1_rule`, stigId: `APSC-DV-00${n}`, severity, title: `Title of rule ${n}`, discussion: '', checkText: '', fixText: '',
  ccis: [`CCI-00${n}`, 'CCI-000366'], legacyIds: [], contentHash: 'x',
})
const item = (n: number, status: Status, over: Partial<ItemState> = {}): ItemState => ({
  groupId: `V-${n}`, status, findingDetails: `Details for ${n}`, comments: '', severityOverride: null, overrideJustification: '', needsRereview: false, ...over,
})
const doc = (rules: ParsedRule[], items: ItemState[]): ChecklistDoc => ({ benchmarkTitle: 'Application Security and Development STIG', version: 6, release: 5, target: { hostName: '', ipAddress: '', macAddress: '', fqdn: '', comments: '', role: 'None', isWebOrDatabase: false, technologyArea: '' } as ChecklistDoc['target'], rules, items })
const opts = { defaults: { I: 30, II: 90, III: 180 }, firstOpened: { 'V-1': '2026-03-10', 'V-2': '2026-02-01', 'V-3': '2026-01-15', 'V-4': '2026-01-01', 'V-5': '2026-03-01' }, source: 'ASD STIG V6R5 (ASTRA)' }
const plan = (over: Partial<PoamPlan> = {}): PoamPlan => ({ scheduledCompletion: null, milestones: [], mitigations: '', resources: '', pointOfContact: '', ...over })

test('one row per Open item, CAT I first and then the longest open, with the STIG identifiers and CCIs', () => {
  const d = doc([rule(1, 'medium'), rule(2, 'high'), rule(3, 'medium'), rule(4, 'low'), rule(5, 'high')],
    [item(1, 'open'), item(2, 'open'), item(3, 'open'), item(4, 'not_a_finding'), item(5, 'not_reviewed')])
  const rows = buildPoam(d, {}, opts)
  expect(rows.map((r) => r.securityChecks)).toEqual(['APSC-DV-002 / SV-2r1_rule / V-2', 'APSC-DV-003 / SV-3r1_rule / V-3', 'APSC-DV-001 / SV-1r1_rule / V-1'])
  expect(rows.map((r) => r.item)).toEqual([1, 2, 3])
  expect(rows[0]).toMatchObject({ rawSeverity: 'I', status: 'Ongoing', source: 'ASD STIG V6R5 (ASTRA)', cci: ['CCI-002', 'CCI-000366'], openedOn: '2026-02-01' })
  expect(rows[0]!.description).toBe('Title of rule 2\n\nDetails for 2')
})

test('with no plan the completion date is the first-opened date plus the default for the category, and the comments say so', () => {
  const d = doc([rule(1, 'medium'), rule(2, 'high'), rule(4, 'low')], [item(1, 'open'), item(2, 'open'), item(4, 'open')])
  const rows = buildPoam(d, {}, opts)
  expect(rows.map((r) => [r.rawSeverity, r.scheduledCompletion])).toEqual([['I', '2026-03-03'], ['II', '2026-06-08'], ['III', '2026-06-30']])
  expect(rows.every((r) => /default/i.test(r.comments))).toBe(true)
})

test('a plan supplies the date, milestones, mitigations, resources and contact, and no default note', () => {
  const d = doc([rule(1, 'medium')], [item(1, 'open')])
  const [row] = buildPoam(d, { 'V-1': plan({ scheduledCompletion: '2026-09-30', milestones: [{ text: 'Upgrade the library', due: '2026-08-01' }, { text: 'Retest', due: '2026-09-15' }], mitigations: 'WAF rule', resources: '2 days', pointOfContact: 'R. Alvarez' }) }, opts)
  expect(row).toMatchObject({ scheduledCompletion: '2026-09-30', mitigations: 'WAF rule', resources: '2 days', pointOfContact: 'R. Alvarez', comments: '' })
  expect(row!.milestones).toBe('1. Upgrade the library (2026-08-01)\n2. Retest (2026-09-15)')
})

test('a severity override reports the overridden category and says so in the comments', () => {
  const d = doc([rule(1, 'high')], [item(1, 'open', { severityOverride: 'low', overrideJustification: 'Internal only' })])
  const [row] = buildPoam(d, { 'V-1': plan({ scheduledCompletion: '2026-09-30' }) }, opts)
  expect(row!.rawSeverity).toBe('III')
  expect(row!.comments).toContain('CAT I')
  expect(row!.comments).toContain('Internal only')
})

const marking = resolveMarking({ preset: 'cui' })
test('the CSV carries the marking on its first and last line, escapes cells and keeps formulas as text', () => {
  const d = doc([{ ...rule(1, 'medium'), title: '=HYPERLINK("http://x","click"), then' }], [item(1, 'open', { findingDetails: 'line one\nline "two"' })])
  const csv = poamToCsv(buildPoam(d, { 'V-1': plan({ scheduledCompletion: '2026-09-30', mitigations: '+1 reviewer', pointOfContact: '@sec' }) }, opts), marking)
  const lines = csv.trimEnd().split('\n')
  expect(lines[0]).toBe(marking.text)
  expect(lines.at(-1)).toBe(marking.text)
  expect(lines[1]).toBe(POAM_COLUMNS.map((c) => c.header).join(','))
  expect(csv).toContain(`"'=HYPERLINK(""http://x"",""click""), then\n\nline one\nline ""two"""`)
  expect(csv).toContain(`'+1 reviewer`)
  expect(csv).toContain(`'@sec`)
})

const sheetText = (file: Uint8Array, name: string) => strFromU8(unzipSync(file)[name]!)
test('the workbook has one sheet with the marking in the first and last row and the same cells as the CSV', async () => {
  const d = doc([rule(1, 'medium'), rule(2, 'high')], [item(1, 'open'), item(2, 'open', { findingDetails: 'a < b & "c"' })])
  const rows = buildPoam(d, {}, opts)
  const file = await poamToXlsx(rows, marking)
  expect(Object.keys(unzipSync(file)).filter((n) => n.startsWith('xl/worksheets/'))).toEqual(['xl/worksheets/sheet1.xml'])
  const xml = sheetText(file, 'xl/worksheets/sheet1.xml')
  const cells = [...xml.matchAll(/<row r="(\d+)"[^>]*>(.*?)<\/row>/gs)].map((m) => [...m[2]!.matchAll(/<t[^>]*>(.*?)<\/t>/gs)].map((t) => t[1]))
  expect(cells[0]).toEqual([marking.text])
  expect(cells.at(-1)).toEqual([marking.text])
  expect(cells[1]).toEqual(POAM_COLUMNS.map((c) => c.header.replace('&', '&amp;')))
  expect(cells).toHaveLength(rows.length + 3)
  expect(xml).toContain('a &lt; b &amp; "c"')
  expect(cells[2]![1]).toContain('Title of rule 2')
})

test('a team workbook has a combined sheet first and one sheet per repository with safe, distinct names', async () => {
  const d = doc([rule(1, 'medium')], [item(1, 'open')])
  const rows = buildPoam(d, {}, opts)
  const file = await poamWorkbook([{ name: 'All repositories', rows: [...rows, ...rows] }, { name: 'acme/payments-api:with[a]very*long?name-over-31', rows }, { name: 'acme/payments-api:with[a]very*long?name-over-31', rows }], marking)
  const book = sheetText(file, 'xl/workbook.xml')
  const names = [...book.matchAll(/<sheet name="([^"]*)"/g)].map((m) => m[1]!)
  expect(names[0]).toBe('All repositories')
  expect(names).toHaveLength(3)
  expect(new Set(names).size).toBe(3)
  expect(names.every((n) => n.length <= 31 && !/[\\/?*[\]:]/.test(n))).toBe(true)
})

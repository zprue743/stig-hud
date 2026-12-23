import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import {
  ChecklistFormatError, exportCkl, exportCklb, parseChecklistFile, parseChecklistStigs, previewImport, type ChecklistDoc,
} from '../src/interchange'
import type { ItemState } from '../src/types'
import { parseXccdf } from '../src/xccdf'

const fx = (n: string) => readFileSync(path.join(import.meta.dirname, 'fixtures', n), 'utf8')
const bench = parseXccdf(fx('mini-xccdf.xml'))
const item = (groupId: string, p: Partial<ItemState> = {}): ItemState => ({
  groupId, status: 'not_reviewed', findingDetails: '', comments: '', severityOverride: null, overrideJustification: '', needsRereview: false, ...p,
})
const items: ItemState[] = [
  item('V-222400', { status: 'open', findingDetails: 'Assertions have no NotOnOrAfter.\nSeen in saml.ts.', comments: 'Ticket APP-12.' }),
  item('V-222576', { status: 'not_a_finding', findingDetails: 'Secure flag is set in session.ts.', comments: 'Verified by the team.', severityOverride: 'low', overrideJustification: 'Internal network only.' }),
  item('V-222653', { status: 'not_applicable', findingDetails: 'No in-house code in this component.', comments: 'Vendor product.' }),
]
const doc: ChecklistDoc = {
  benchmarkTitle: bench.title, version: 6, release: 5,
  target: { hostName: 'app-server', fqdn: 'app-server.example.test', role: 'Member Server', comments: 'Production web tier' },
  rules: bench.rules, items,
}
const formats = [['cklb', exportCklb, 'sample.cklb'], ['ckl', exportCkl, 'sample.ckl']] as const

test.each(formats)('parsing the %s fixture yields the statuses, texts, override, version and target', (format, _e, file) => {
  const p = parseChecklistFile(fx(file))
  expect(p.format).toBe(format)
  expect(p.items).toEqual(items)
  expect([p.version, p.release]).toEqual([6, 5])
  expect(p.target).toEqual(doc.target)
  expect(p.benchmarkTitle).toBe(bench.title)
})

test.each(formats)('%s: export then parse gives the same items', (_f, exp) => {
  expect(parseChecklistFile(exp(doc)).items).toEqual(items)
})

test.each(formats)('%s: export, parse, export is byte-identical', (_f, exp) => {
  const first = exp(doc)
  const p = parseChecklistFile(first)
  expect(exp({ ...doc, target: p.target, items: p.items })).toBe(first)
})

test('awkward text survives a round trip in both formats', () => {
  const awkward = 'if (a < b && c > d) {\n\treturn "x" + \'y\'\n}\r\n  ]]> trailing  '
  const d = { ...doc, items: [item('V-222400', { status: 'open', findingDetails: awkward, comments: '<script>&amp;</script>' }), ...items.slice(1)] }
  for (const [, exp] of formats) {
    const back = parseChecklistFile(exp(d)).items[0]!
    expect(back.findingDetails).toBe(awkward.replace(/\r\n/g, '\n'))
    expect(back.comments).toBe('<script>&amp;</script>')
  }
})

test('status names from STIG Viewer map to ours, and an unknown one is treated as not reviewed', () => {
  const ckl = exportCkl(doc).replace('<STATUS>Open</STATUS>', '<STATUS>Not_Reviewed</STATUS>').replace('<STATUS>NotAFinding</STATUS>', '<STATUS>Something</STATUS>')
  expect(parseChecklistFile(ckl).items.map((i) => i.status)).toEqual(['not_reviewed', 'not_reviewed', 'not_applicable'])
})

test('previewImport lists only items that differ and keeps the current re-review flag', () => {
  const current = [item('V-222400', { needsRereview: true }), items[1]!, items[2]!]
  const pv = previewImport(current, parseChecklistFile(exportCklb(doc)), { version: 6, release: 5 })
  expect(pv.versionMismatch).toBe(false)
  expect(pv.unmatched).toEqual([])
  expect(pv.changes).toEqual([{ groupId: 'V-222400', from: current[0], to: { ...items[0]!, needsRereview: true } }])
})

test('an incoming rule that is not in the checklist is listed as unmatched', () => {
  const pv = previewImport(items.slice(0, 2), parseChecklistFile(exportCkl(doc)), { version: 6, release: 5 })
  expect(pv.unmatched).toEqual(['V-222653'])
  expect(pv.changes).toEqual([])
})

test('a different version is reported and matched rules are still previewed', () => {
  const pv = previewImport([item('V-222400')], parseChecklistFile(exportCklb(doc)), { version: 6, release: 4 })
  expect(pv.versionMismatch).toBe(true)
  expect(pv.changes.map((c) => c.groupId)).toEqual(['V-222400'])
})

test('a CKLB with several STIGs returns each one', () => {
  const j = JSON.parse(exportCklb(doc))
  j.stigs.push({ ...j.stigs[0], stig_name: 'Another STIG', version: '2', release_info: 'Release: 1 Benchmark Date: 01 Jan 2026' })
  const all = parseChecklistStigs(JSON.stringify(j))
  expect(all.map((s) => [s.benchmarkTitle, s.version, s.release])).toEqual([[bench.title, 6, 5], ['Another STIG', 2, 1]])
})

test('a file that is neither a CKLB nor a CKL is rejected', () => {
  expect(() => parseChecklistFile('hello')).toThrow(ChecklistFormatError)
  expect(() => parseChecklistFile('{"a":1}')).toThrow(ChecklistFormatError)
  expect(() => parseChecklistFile('<html><body/></html>')).toThrow(ChecklistFormatError)
  expect(() => parseChecklistFile('')).toThrow(ChecklistFormatError)
})

test.each(formats)('%s: parsing keeps each rule ID so an import can tell a changed rule revision', (_f, exp) => {
  const parsed = parseChecklistFile(exp(doc))
  expect(parsed.ruleIds['V-222400']).toBe('SV-222400r960759_rule')
  expect(Object.keys(parsed.ruleIds)).toHaveLength(doc.rules.length)
})

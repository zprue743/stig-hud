import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { contentHash, normalizeText, parseXccdf, XccdfError } from '../src/index'

const read = (name: string) => readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8')
const V6R5 = path.join(import.meta.dirname, '../../../packs/asd/catalog/U_ASD_STIG_V6R5_Manual-xccdf.xml')

test('parses benchmark header', () => {
  const b = parseXccdf(read('mini-xccdf.xml'))
  expect(b).toMatchObject({ version: 6, release: 5, releaseDate: '2025-10-01' })
  expect(b.title).toBe('Application Security and Development Security Technical Implementation Guide')
  expect(b.rules).toHaveLength(3)
})
test('parses a rule', () => {
  const r = parseXccdf(read('mini-xccdf.xml')).rules[0]!
  expect(r.groupId).toBe('V-222400')
  expect(r.ruleId).toMatch(/^SV-222400r\d+_rule$/)
  expect(r.stigId).toBe('APSC-DV-000200')
  expect(r.severity).toBe('high')
  expect(r.ccis).toEqual(['CCI-000068', 'CCI-001453'])
  expect(r.legacyIds).toHaveLength(1)
  expect(r.discussion).not.toContain('<VulnDiscussion>')
  expect(r.discussion).toContain('Second paragraph with an ampersand & in it.')
  expect(r.checkText).toContain('this is a finding')
  expect(r.contentHash).toMatch(/^[0-9a-f]{64}$/)
})
test('hash ignores whitespace differences', () => {
  const a = { severity: 'high', title: 'T', discussion: 'a  b\n', checkText: 'c', fixText: 'f' } as const
  expect(contentHash(a)).toBe(contentHash({ ...a, discussion: ' a b' }))
  expect(contentHash(a)).not.toBe(contentHash({ ...a, checkText: 'changed' }))
  expect(normalizeText('  a \n\t b ')).toBe('a b')
})
test('tolerates unusual rules', () => {
  const b = parseXccdf(read('odd-xccdf.xml'))
  expect(b.release).toBe(0)
  expect(b.releaseDate).toBeNull()
  expect(b.rules).toHaveLength(3)
  expect(b.rules[0]!.discussion).toBe('')
  expect(b.rules[1]!.fixText).toBe('First fix.\n\nSecond fix.')
  expect(b.rules[1]!.discussion).toContain('Discussion B')
  expect(b.rules[2]!.checkText).toContain('<script>')
  expect(b.rules[2]!.checkText).toContain('& inline')
  expect(b.rules[2]!.ccis).toEqual([])
})
test('rejects a file with no Benchmark root', () => {
  expect(() => parseXccdf('<foo/>')).toThrow(XccdfError)
  expect(() => parseXccdf('not xml at all')).toThrow(XccdfError)
})
test.skipIf(!existsSync(V6R5))('real V6R5 has 286 rules split 34/230/22', () => {
  const b = parseXccdf(readFileSync(V6R5, 'utf8'))
  const n = (s: string) => b.rules.filter((r) => r.severity === s).length
  expect([b.rules.length, n('high'), n('medium'), n('low')]).toEqual([286, 34, 230, 22])
  expect(b).toMatchObject({ version: 6, release: 5, releaseDate: '2026-09-30' })
  expect(b.rules.every((r) => r.checkText.length > 0 && r.fixText.length > 0 && r.stigId.startsWith('APSC-DV-'))).toBe(true)
})

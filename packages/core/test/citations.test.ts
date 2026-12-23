import { describe, expect, it } from 'vitest'
import { verifyAssessment, verifyCitation } from '../src/citations'
import type { Assessment, Citation } from '../src/types'

const FILE = [
  'import { db } from "./db"',                                        // 1
  '',                                                                // 2
  'export async function searchReports(region: string, q: string) {', // 3
  "    const sql = \"SELECT * FROM reports WHERE region = '\" + region + \"'\"", // 4
  '\treturn db.query(sql)   ',                                        // 5
  '}',                                                               // 6
  '',                                                                // 7
  'export function close() {',                                       // 8
  '  return db.end()',                                               // 9
  '}',                                                               // 10
].join('\n')
const files: Record<string, string> = { 'src/reports.ts': FILE, 'src/crlf.ts': 'a = 1\r\nb = 2\r\n', 'src/twice.ts': Array.from({ length: 80 }, (_, i) => (i === 9 || i === 59 ? 'log.info(user)' : `line ${i + 1}`)).join('\n') }
const read = (p: string) => files[p] ?? null
const cite = (over: Partial<Citation> = {}): Citation => ({ path: 'src/reports.ts', startLine: 4, endLine: 5, quote: "const sql = \"SELECT * FROM reports WHERE region = '\" + region + \"'\"\nreturn db.query(sql)", ...over })

describe('verifyCitation', () => {
  it('passes an exact quote', () => {
    expect(verifyCitation(cite({ startLine: 3, endLine: 3, quote: 'export async function searchReports(region: string, q: string) {' }), read)).toEqual({ ok: true })
  })

  it('ignores indentation, trailing whitespace and line ending differences', () => {
    expect(verifyCitation(cite(), read)).toEqual({ ok: true })
    expect(verifyCitation(cite({ quote: '   return   db.query(sql)' }), read)).toEqual({ ok: true })
    expect(verifyCitation({ path: 'src/crlf.ts', startLine: 1, endLine: 2, quote: 'a = 1\nb = 2' }, read)).toEqual({ ok: true })
  })

  it('passes a quote of part of the cited lines', () => {
    expect(verifyCitation(cite({ startLine: 3, endLine: 5, quote: 'return db.query(sql)' }), read)).toEqual({ ok: true })
    expect(verifyCitation(cite({ startLine: 4, endLine: 4, quote: '"SELECT * FROM reports WHERE region = \'" + region' }), read)).toEqual({ ok: true })
  })

  it('fails when the file is not in the snapshot', () => {
    expect(verifyCitation(cite({ path: 'src/nope.ts' }), read)).toEqual({ ok: false, reason: 'file_not_found' })
    expect(verifyCitation(cite({ path: '../../etc/passwd' }), read)).toEqual({ ok: false, reason: 'file_not_found' })
  })

  it('fails a range that cannot exist', () => {
    expect(verifyCitation(cite({ startLine: 0 }), read)).toEqual({ ok: false, reason: 'bad_range' })
    expect(verifyCitation(cite({ startLine: 5, endLine: 4 }), read)).toEqual({ ok: false, reason: 'bad_range' })
    expect(verifyCitation(cite({ startLine: 1.5 }), read)).toEqual({ ok: false, reason: 'bad_range' })
    expect(verifyCitation(cite({ startLine: 40, endLine: 44, quote: 'nothing like the file' }), read)).toEqual({ ok: false, reason: 'bad_range' })
  })

  it('fails text that is not in the file, and an empty quote', () => {
    expect(verifyCitation(cite({ quote: 'db.query("SELECT 1", [region])' }), read)).toEqual({ ok: false, reason: 'quote_mismatch' })
    expect(verifyCitation(cite({ quote: '' }), read)).toEqual({ ok: false, reason: 'quote_mismatch' })
    expect(verifyCitation(cite({ quote: '  \n ' }), read)).toEqual({ ok: false, reason: 'quote_mismatch' })
  })

  it('corrects the line numbers when the quote is elsewhere in the file exactly once', () => {
    expect(verifyCitation(cite({ startLine: 1, endLine: 2 }), read)).toEqual({ ok: true, corrected: { startLine: 4, endLine: 5 } })
    expect(verifyCitation(cite({ startLine: 5, endLine: 6, quote: 'return db.end()' }), read)).toEqual({ ok: true, corrected: { startLine: 9, endLine: 9 } })
  })

  it('corrects a range that runs past the end of the file when the quote is found', () => {
    expect(verifyCitation(cite({ startLine: 9, endLine: 14, quote: 'return db.end()' }), read)).toEqual({ ok: true, corrected: { startLine: 9, endLine: 9 } })
  })

  it('corrects a repeated quote only to the nearest occurrence within 20 lines', () => {
    const c = { path: 'src/twice.ts', quote: 'log.info(user)' }
    expect(verifyCitation({ ...c, startLine: 12, endLine: 12 }, read)).toEqual({ ok: true, corrected: { startLine: 10, endLine: 10 } })
    expect(verifyCitation({ ...c, startLine: 55, endLine: 56 }, read)).toEqual({ ok: true, corrected: { startLine: 60, endLine: 60 } })
    expect(verifyCitation({ ...c, startLine: 34, endLine: 35 }, read)).toEqual({ ok: false, reason: 'quote_mismatch' })
    expect(verifyCitation({ ...c, startLine: 10, endLine: 10 }, read)).toEqual({ ok: true })
  })
})

const assessment = (over: Partial<Assessment> = {}): Assessment => ({ groupId: 'V-222607', status: 'open', confidence: 'high', rationale: 'r', findingDetails: 'f', citations: [cite()], ...over })

describe('verifyAssessment', () => {
  it('keeps citations that hold and stores corrected line numbers', () => {
    const out = verifyAssessment(assessment({ citations: [cite(), cite({ startLine: 1, endLine: 1 })] }), read)
    expect(out.dropped).toEqual([])
    expect(out.assessment.status).toBe('open')
    expect(out.assessment.citations.map((c) => [c.startLine, c.endLine])).toEqual([[4, 5], [4, 5]])
  })

  it('drops citations that fail and says why', () => {
    const bad = cite({ quote: 'made up' })
    const out = verifyAssessment(assessment({ citations: [cite(), bad] }), read)
    expect(out.assessment.citations).toHaveLength(1)
    expect(out.dropped).toEqual([{ citation: bad, reason: 'quote_mismatch' }])
    expect(out.assessment.status).toBe('open')
  })

  it('turns Open or Not a finding with no citation left into undetermined', () => {
    for (const status of ['open', 'not_a_finding'] as const) {
      const out = verifyAssessment(assessment({ status, citations: [cite({ path: 'gone.ts' })] }), read)
      expect(out.assessment.status).toBe('undetermined')
      expect(out.assessment.citations).toEqual([])
      expect(out.dropped[0]!.reason).toBe('file_not_found')
    }
    expect(verifyAssessment(assessment({ citations: [] }), read).assessment.status).toBe('undetermined')
  })

  it('leaves Not applicable and undetermined results with no citations alone', () => {
    for (const status of ['not_applicable', 'undetermined'] as const) {
      const a = assessment({ status, citations: [] })
      expect(verifyAssessment(a, read)).toEqual({ assessment: a, dropped: [] })
    }
  })

  it('does not change the assessment it was given', () => {
    const a = assessment({ citations: [cite({ startLine: 1, endLine: 1 })] })
    verifyAssessment(a, read)
    expect(a.citations[0]!.startLine).toBe(1)
  })
})

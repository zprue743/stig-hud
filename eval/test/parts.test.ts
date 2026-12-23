import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { verifyCitation } from '../src/citations.js'
import { RepoTools } from '../src/repoTools.js'
import { loadRules } from '../src/rules.js'
import type { Answer } from '../src/types.js'

const root = path.join(import.meta.dirname, '..')
const app = path.join(root, 'sample-app')
const xccdf = path.join(root, '..', 'packs', 'asd', 'catalog', 'U_ASD_STIG_V6R5_Manual-xccdf.xml')

describe('verifyCitation', () => {
  const read = (p: string) => (p === 'a.ts' ? 'one\n  const  x = 1\nthree' : null)
  it('accepts a quote found in the range, ignoring whitespace differences', () => {
    expect(verifyCitation({ path: 'a.ts', startLine: 2, endLine: 2, quote: 'const x = 1' }, read)).toEqual({ ok: true })
  })
  it('rejects a missing file, a bad range, and a quote that is elsewhere or empty', () => {
    expect(verifyCitation({ path: 'b.ts', startLine: 1, endLine: 1, quote: 'one' }, read)).toEqual({ ok: false, reason: 'file_not_found' })
    expect(verifyCitation({ path: 'a.ts', startLine: 2, endLine: 9, quote: 'one' }, read)).toEqual({ ok: false, reason: 'bad_range' })
    expect(verifyCitation({ path: 'a.ts', startLine: 0, endLine: 1, quote: 'one' }, read)).toEqual({ ok: false, reason: 'bad_range' })
    expect(verifyCitation({ path: 'a.ts', startLine: 1, endLine: 1, quote: 'three' }, read)).toEqual({ ok: false, reason: 'quote_mismatch' })
    expect(verifyCitation({ path: 'a.ts', startLine: 1, endLine: 1, quote: '  ' }, read)).toEqual({ ok: false, reason: 'quote_mismatch' })
  })
})

describe('RepoTools', () => {
  const repo = new RepoTools(app)
  it('lists files with forward slashes and no dependencies', () => {
    const files = repo.listFiles()
    expect(files).toContain('src/reports/reportRepository.ts')
    expect(files.some((f) => f.includes('node_modules'))).toBe(false)
  })
  it('refuses paths outside the repository', () => {
    expect(repo.readRaw('../answers.yaml')).toBeNull()
    expect(repo.readRaw('/etc/passwd')).toBeNull()
    expect(repo.readRaw('src/../../answers.yaml')).toBeNull()
    expect(repo.readFile('../answers.yaml')).toMatch(/^error/)
  })
  it('reads with line numbers and searches', () => {
    expect(repo.readFile('src/auth/passwordPolicy.ts', 6, 6)).toContain('6: const MIN_LENGTH = 8')
    expect(repo.search('createHash')).toContain('src/auth/passwordHash.ts:')
    expect(repo.search('(')).toBe('error: invalid regular expression')
    expect(repo.search('zzz-not-here')).toBe('no matches')
  })
  it('cannot see the answer key', () => {
    expect(repo.search('cannot_tell_from_code')).toBe('no matches')
  })
})

describe('benchmark and answer key', () => {
  const rules = loadRules(xccdf)
  const answers = parse(readFileSync(path.join(root, 'answers.yaml'), 'utf8')) as Answer[]
  it('reads ASD V6R5', () => {
    expect(rules).toHaveLength(286)
    expect(rules.filter((r) => r.severity === 'high')).toHaveLength(34)
    const sqli = rules.find((r) => r.groupId === 'V-222607')!
    expect(sqli.title).toBe('The application must not be vulnerable to SQL Injection.')
    expect(sqli.stigId).toBe('APSC-DV-002540')
    expect(sqli.check).toContain('SQL injection')
    expect(sqli.discussion.length).toBeGreaterThan(50)
    expect(sqli.discussion).not.toContain('<VulnDiscussion>')
    expect(sqli.fix.length).toBeGreaterThan(10)
  })
  it('has 24 distinct rules in the agreed mix, all in the benchmark, with real evidence files', () => {
    expect(answers).toHaveLength(24)
    expect(new Set(answers.map((a) => a.groupId)).size).toBe(24)
    const count = (e: string) => answers.filter((a) => a.expected === e).length
    expect([count('open'), count('not_a_finding'), count('not_applicable'), count('cannot_tell_from_code')]).toEqual([8, 8, 4, 4])
    for (const a of answers) {
      expect(rules.some((r) => r.groupId === a.groupId), a.groupId).toBe(true)
      for (const p of a.evidencePaths) expect(existsSync(path.join(app, p)), `${a.groupId} ${p}`).toBe(true)
    }
    const catI = answers.filter((a) => rules.find((r) => r.groupId === a.groupId)!.severity === 'high')
    expect(catI.length).toBeGreaterThanOrEqual(6)
  })
})

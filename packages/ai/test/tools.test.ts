import path from 'node:path'
import type { Assessment, ParsedRule } from '@astra/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildRepoTools, MAX_MATCHES, MAX_READ_LINES } from '../src/tools'
import { Workspace } from '../src/workspace'

/** The sample application the accuracy evaluation runs against; its seeded flaws are listed in eval/answers.yaml. */
export const SAMPLE_APP = path.join(import.meta.dirname, '../../../eval/sample-app')

const rule: ParsedRule = { groupId: 'V-222607', ruleId: 'SV-222607r1_rule', stigId: 'APSC-DV-002540', severity: 'high', title: 'The application must not be vulnerable to SQL Injection.', discussion: 'd', checkText: 'Review the code.', fixText: 'Use parameterized queries.', ccis: [], legacyIds: [], contentHash: 'h' }
let ws: Workspace
const recorded: Assessment[] = []
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Run = (input: any) => Promise<any>
let run: Record<string, Run>

function toolsFor(workspace: Workspace, allowWrite = false) {
  const tools = buildRepoTools({ workspace, rules: new Map([[rule.groupId, rule]]), profile: 'A payments API in TypeScript.', onAssessment: (a) => recorded.push(a), allowWrite })
  const out: Record<string, Run> = {}
  for (const [name, t] of Object.entries(tools)) out[name] = (input) => Promise.resolve(t.execute!(input, { toolCallId: 't', messages: [] } as never))
  return out
}
beforeAll(async () => {
  ws = await Workspace.fromDirectory(SAMPLE_APP, { exclude: ['.env*'], maxFileBytes: 400_000 })
  run = toolsFor(ws)
})
afterAll(() => ws.dispose())

describe('repository tools', () => {
  it('offers the six read-only tools, and the two writing ones only when asked', () => {
    expect(Object.keys(run).sort()).toEqual(['get_profile', 'get_rule', 'list_files', 'read_file', 'record_assessment', 'search_code'])
    expect(Object.keys(toolsFor(ws, true))).toEqual(expect.arrayContaining(['write_file', 'delete_file']))
  })

  it('lists files by glob', async () => {
    const r = await run.list_files!({ glob: 'src/reports/*.ts' })
    // One short line per file, size then path: the list is sent back to the model on every later step.
    expect(r.files.map((f: string) => f.replace(/^\d+ /, ''))).toEqual(['src/reports/reportRepository.ts', 'src/reports/routes.ts'])
    expect(Number(r.files[0].split(' ')[0])).toBeGreaterThan(0)
    const capped = await run.list_files!({ limit: 3 })
    expect(capped.files).toHaveLength(3)
    expect(capped.truncated).toBe(true)
    expect(capped.total).toBeGreaterThan(3)
  })

  it('reads a file with numbered lines, and a range of it', async () => {
    const r = await run.read_file!({ path: 'src/reports/reportRepository.ts' })
    expect(r.content.split('\n')[0]).toMatch(/^1: /)
    expect(r.content).toMatch(/^21: .*SELECT id, title, region/m)
    expect(r.total_lines).toBeGreaterThan(21)
    const part = await run.read_file!({ path: 'src/reports/reportRepository.ts', start_line: 21, end_line: 22 })
    expect(part.content.split('\n')).toHaveLength(2)
    expect(part).toMatchObject({ start_line: 21, end_line: 22, truncated: false })
  })

  it('caps a read at 400 lines', async () => {
    const big = await Workspace.fromDirectory(SAMPLE_APP, { exclude: [], maxFileBytes: 400_000 })
    big.write('long.txt', Array.from({ length: 1000 }, (_, i) => `line ${i + 1}`).join('\n'))
    const r = await toolsFor(big).read_file!({ path: 'long.txt' })
    expect(r.content.split('\n')).toHaveLength(MAX_READ_LINES)
    expect(r).toMatchObject({ end_line: 400, total_lines: 1000, truncated: true })
    const next = await toolsFor(big).read_file!({ path: 'long.txt', start_line: 401 })
    expect(next.content.split('\n')[0]).toBe('401: line 401')
  })

  it('answers a bad path with an error instead of throwing', async () => {
    expect(await run.read_file!({ path: '../x' })).toMatchObject({ error: 'outside' })
    expect(await run.read_file!({ path: '/etc/passwd' })).toMatchObject({ error: 'outside' })
    expect(await run.read_file!({ path: 'src/nope.ts' })).toMatchObject({ error: 'not_found' })
  })

  it('searches with a regular expression and reports the line', async () => {
    const r = await run.search_code!({ pattern: "SELECT .* '\" \\+" })
    expect(r.matches).toEqual([expect.stringMatching(/^src\/reports\/reportRepository\.ts:21: .*SELECT/)])
    expect(r.truncated).toBe(false)
    const scoped = await run.search_code!({ pattern: 'select', glob: 'src/users/**' })
    expect(scoped.matches.every((m: string) => m.startsWith('src/users/'))).toBe(true)
    expect(scoped.matches.length).toBeGreaterThan(0)
  })

  it('answers an invalid pattern with an error', async () => {
    expect(await run.search_code!({ pattern: '(' })).toMatchObject({ error: 'invalid_pattern' })
  })

  it('caps matches at 200 and says so', async () => {
    const big = await Workspace.fromDirectory(SAMPLE_APP, { exclude: [], maxFileBytes: 400_000 })
    big.write('many.txt', Array.from({ length: 500 }, () => 'needle_xyz').join('\n'))
    const r = await toolsFor(big).search_code!({ pattern: 'needle_xyz' })
    expect(r.matches).toHaveLength(MAX_MATCHES)
    expect(r.truncated).toBe(true)
  })

  it('ends a pattern that would run for ever, without holding up anything else', async () => {
    const big = await Workspace.fromDirectory(SAMPLE_APP, { exclude: [], maxFileBytes: 400_000 })
    big.write('aaa.txt', 'the needle is here')
    big.write('trap.txt', `${'a'.repeat(60)}!`)
    let ticks = 0
    const clock = setInterval(() => ticks++, 50)
    const r = await toolsFor(big).search_code!({ pattern: 'needle|^(a+)+$', glob: '*.txt' })
    clearInterval(clock)
    expect(r).toMatchObject({ timed_out: true, matches: ['aaa.txt:1: the needle is here'] })
    expect(ticks).toBeGreaterThan(20)
  })

  it('returns rule text and the profile', async () => {
    expect(await run.get_rule!({ group_id: 'V-222607' })).toMatchObject({ stig_id: 'APSC-DV-002540', check: 'Review the code.', fix: 'Use parameterized queries.' })
    expect(await run.get_rule!({ group_id: 'V-1' })).toMatchObject({ error: 'unknown_rule' })
    expect(await run.get_profile!({})).toEqual({ profile: 'A payments API in TypeScript.' })
  })

  it('records a valid assessment once', async () => {
    recorded.length = 0
    const r = await run.record_assessment!({ group_id: 'V-222607', status: 'open', confidence: 'high', rationale: 'The query is built by concatenation.', finding_details: 'reportRepository.ts line 21 concatenates the region.', citations: [{ path: 'src/reports/reportRepository.ts', start_line: 21, end_line: 22, quote: 'WHERE region' }] })
    expect(r).toEqual({ accepted: true })
    expect(recorded).toEqual([{ groupId: 'V-222607', status: 'open', confidence: 'high', rationale: 'The query is built by concatenation.', findingDetails: 'reportRepository.ts line 21 concatenates the region.', citations: [{ path: 'src/reports/reportRepository.ts', startLine: 21, endLine: 22, quote: 'WHERE region' }] }])
  })

  it('refuses an open finding with no details, a backwards citation and an unknown rule', async () => {
    recorded.length = 0
    const base = { group_id: 'V-222607', status: 'open', confidence: 'high', rationale: 'r', citations: [] }
    expect(await run.record_assessment!({ ...base, finding_details: '  ' })).toMatchObject({ error: 'invalid' })
    expect(await run.record_assessment!({ ...base, finding_details: 'x', citations: [{ path: 'a', start_line: 5, end_line: 2, quote: 'q' }] })).toMatchObject({ error: 'invalid' })
    expect(await run.record_assessment!({ ...base, group_id: 'V-999999', finding_details: 'x' })).toMatchObject({ error: 'unknown_rule' })
    expect(await run.record_assessment!({ ...base, status: 'bogus', finding_details: 'x' })).toMatchObject({ error: 'invalid' })
    expect(recorded).toEqual([])
  })

  it('writes only to the overlay', async () => {
    const w = await Workspace.fromDirectory(SAMPLE_APP, { exclude: ['.env*'], maxFileBytes: 400_000 })
    const t = toolsFor(w, true)
    expect(await t.write_file!({ path: 'src/new.ts', content: 'export {}' })).toEqual({ written: 'src/new.ts' })
    expect(await t.write_file!({ path: '../evil', content: 'x' })).toMatchObject({ error: 'outside' })
    expect(await t.delete_file!({ path: 'src/config/mail.ts' })).toEqual({ deleted: 'src/config/mail.ts' })
    expect(w.changes().map((c) => c.path)).toEqual(['src/config/mail.ts', 'src/new.ts'])
    // The directory itself is untouched.
    const fresh = await Workspace.fromDirectory(SAMPLE_APP, { exclude: [], maxFileBytes: 400_000 })
    expect(fresh.list('src/new.ts')).toEqual([])
    expect(fresh.list('src/config/mail.ts')).toHaveLength(1)
  })
})

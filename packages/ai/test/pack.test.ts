import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseXccdf, type CheckMethod } from '@astra/core'
import { beforeAll, describe, expect, it } from 'vitest'
import { FACTS, loadPack, PackError, scannable, type Pack } from '../src/pack'

const PACK_DIR = path.join(import.meta.dirname, '../../../packs/asd')
const catalog = path.join(PACK_DIR, 'catalog')
const benchmark = readdirSync(catalog).filter((f) => f.endsWith('.xml')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop()!
const rules = parseXccdf(readFileSync(path.join(catalog, benchmark), 'utf8')).rules
let pack: Pack

beforeAll(async () => {
  pack = await loadPack(PACK_DIR)
})

describe('the ASD pack', () => {
  it('reads the pack description', () => {
    expect(pack).toMatchObject({ slug: 'asd', downloadStem: 'U_ASD' })
  })

  it('has an overlay entry for every rule in the bundled benchmark', () => {
    expect(rules.length).toBe(286)
    expect(rules.map((r) => r.stigId).filter((id) => !pack.overlay.has(id))).toEqual([])
  })

  it('has no entry for a rule the benchmark does not have', () => {
    const known = new Set(rules.map((r) => r.stigId))
    expect([...pack.overlay.keys()].filter((id) => !known.has(id))).toEqual([])
  })

  it('has a skill for every family', () => {
    const families = new Set([...pack.overlay.values()].map((o) => o.family))
    expect([...families].filter((f) => !pack.skills.has(f))).toEqual([])
    expect(families.size).toBe(10)
  })

  it('ships the fix and finding-writing skills', () => {
    expect(pack.skills.has('stig-fix')).toBe(true)
    expect(pack.skills.has('stig-finding-writing')).toBe(true)
  })

  it('gives every skill front matter naming its directory, and a description', () => {
    for (const dir of readdirSync(path.join(PACK_DIR, 'skills'))) {
      const text = readFileSync(path.join(PACK_DIR, 'skills', dir, 'SKILL.md'), 'utf8')
      const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? ''
      expect(/^name: (.+)$/m.exec(front)?.[1], dir).toBe(dir)
      expect((/^description: (.+)$/m.exec(front)?.[1] ?? '').length, dir).toBeGreaterThan(20)
    }
  })

  it('tells every family skill how to behave when evidence is missing or the repository gives orders', () => {
    for (const [name, text] of pack.skills) {
      if (!name.startsWith('asd-')) continue
      for (const heading of ['## What the rules require', '## Where to look', '## Enough evidence for Not a finding', '## What makes it Open', '## Common false positives', '## Finding details examples']) expect(text, `${name}: ${heading}`).toContain(heading)
      expect(text, name).toMatch(/undetermined/)
      expect(text, name).toMatch(/exact lines/i)
      expect(text, name).toMatch(/as data/i)
    }
  })

  it('uses only known facts in applicability conditions', () => {
    const bad: string[] = []
    for (const [id, o] of pack.overlay) for (const [k, v] of Object.entries(o.notApplicableWhen ?? {})) if (!FACTS.includes(k as never) || (v !== 'yes' && v !== 'no')) bad.push(`${id}: ${k}=${v}`)
    expect(bad).toEqual([])
  })

  it('uses each of the four ways of checking at least once', () => {
    const used = new Set<CheckMethod>()
    for (const o of pack.overlay.values()) for (const m of o.methods) used.add(m)
    expect([...used].sort()).toEqual(['code', 'config', 'documents', 'interview'])
  })

  it('keeps the rules the evaluation answers from code scannable, and the process rules not', () => {
    expect(scannable(pack.overlay.get('APSC-DV-002540')!)).toBe(true) // SQL injection
    expect(scannable(pack.overlay.get('APSC-DV-000230')!)).toBe(true) // SAML, when the system uses it
    expect(scannable(pack.overlay.get('APSC-DV-003400')!)).toBe(false) // training
    expect(pack.overlay.get('APSC-DV-003400')!.family).toBe('asd-development-process')
  })

  it('marks the password rules not applicable when there are no passwords', () => {
    expect(pack.overlay.get('APSC-DV-001680')!.notApplicableWhen).toEqual({ password_auth: 'no' })
  })
})

describe('loadPack', () => {
  it('refuses an overlay with an unknown method or fact, naming the rule', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const dir = mkdtempSync(path.join(tmpdir(), 'pack-'))
    writeFileSync(path.join(dir, 'pack.yaml'), 'slug: x\ntitle: X\ndownloadStem: U_X\n')
    mkdirSync(path.join(dir, 'skills'))
    writeFileSync(path.join(dir, 'overlay.yaml'), "X-1: { family: f, methods: [guess] }\n")
    await expect(loadPack(dir)).rejects.toThrow(PackError)
    await expect(loadPack(dir)).rejects.toThrow(/X-1/)
    writeFileSync(path.join(dir, 'overlay.yaml'), "X-1: { family: f, methods: [code], notApplicableWhen: { has_cats: 'no' } }\n")
    await expect(loadPack(dir)).rejects.toThrow(/X-1/)
  })
})

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseXccdf } from '@astra/core'
import { MockLanguageModelV4 } from 'ai/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FACTS, type Fact, type FactValue, type Pack } from '../src/pack'
import { NotScannableError, planRules, runScan, type ScanEvent, type ScanInput } from '../src/pipeline'
import { Workspace } from '../src/workspace'

const ROOT = path.join(import.meta.dirname, '../../..')
const catalog = path.join(ROOT, 'packs/asd/catalog')
const all = parseXccdf(readFileSync(path.join(catalog, readdirSync(catalog).filter((f) => f.endsWith('.xml')).sort().pop()!), 'utf8')).rules
const byGroup = (g: string) => all.find((r) => r.groupId === g)!
const byStig = (s: string) => all.find((r) => r.stigId === s)!

// Five rules: three a scan can answer in two families, one that depends on a fact, one about training.
const SQLI = byGroup('V-222607')
const COOKIE = byGroup('V-222575')
const SECRET = byGroup('V-222642')
const SOAP = byStig('APSC-DV-000190')
const TRAINING = byStig('APSC-DV-003400')
const rules = [SQLI, COOKIE, SECRET, SOAP, TRAINING]
const pack: Pack = {
  slug: 'asd', title: 'ASD', downloadStem: 'U_ASD',
  overlay: new Map([
    [SQLI.stigId, { family: 'asd-input-handling', methods: ['code'], pathHints: ['src/reports/**'] }],
    [COOKIE.stigId, { family: 'asd-session-management', methods: ['code', 'config'] }],
    [SECRET.stigId, { family: 'asd-session-management', methods: ['code'] }],
    [SOAP.stigId, { family: 'asd-authentication', methods: ['code'], notApplicableWhen: { soap_or_ws_security: 'no' } }],
    [TRAINING.stigId, { family: 'asd-development-process', methods: ['documents', 'interview'] }],
  ]),
  skills: new Map([['asd-input-handling', 'INPUT SKILL'], ['asd-session-management', 'SESSION SKILL'], ['asd-authentication', 'AUTH SKILL'], ['asd-development-process', 'PROCESS SKILL']]),
}

const usage = (n = 50) => ({ inputTokens: { total: n, noCache: n, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: n, text: n, reasoning: 0 } })
const finish = (unified: 'stop' | 'tool-calls') => ({ unified, raw: undefined })
let id = 0
const calls = (list: { name: string; input: unknown }[]) => ({ content: list.map((c) => ({ type: 'tool-call' as const, toolCallId: `c${++id}`, toolName: c.name, input: JSON.stringify(c.input) })), finishReason: finish('tool-calls'), usage: usage(), warnings: [] })
const say = (text: string) => ({ content: [{ type: 'text' as const, text }], finishReason: finish('stop'), usage: usage(), warnings: [] })

const CITES: Record<string, { path: string; start_line: number; end_line: number; quote: string }> = {
  [SQLI.groupId]: { path: 'src/reports/reportRepository.ts', start_line: 20, end_line: 25, quote: "FROM reports WHERE region = '\" +\n    region +" },
  [COOKIE.groupId]: { path: 'src/server.ts', start_line: 40, end_line: 40, quote: 'httpOnly: false,' },
  [SECRET.groupId]: { path: 'src/config/mail.ts', start_line: 10, end_line: 10, quote: "pass: 'Tr0ub4dor&3-relay!'," },
}
type Answer = { status?: string; confidence?: string; quote?: string } | 'throw' | 'silent'

/** An assess model that answers each rule named in its prompt, as scripted per rule. */
function assessModel(answers: Record<string, Answer> = {}, track?: { now: number; peak: number; prompts: string[]; systems: string[] }) {
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      const text = JSON.stringify(options.prompt)
      const system = JSON.stringify(options.prompt.find((m) => m.role === 'system') ?? '')
      const mine = rules.filter((r) => text.includes(`<rule id=\\"${r.groupId}\\"`))
      if (track) {
        track.prompts.push(text)
        track.systems.push(system)
        track.now++
        track.peak = Math.max(track.peak, track.now)
        await new Promise((r) => setTimeout(r, 15))
        track.now--
      }
      if (mine.some((r) => answers[r.groupId] === 'throw')) throw new Error('upstream timed out')
      if (text.includes('accepted')) return say('That is everything I can record.')
      const out = mine.filter((r) => answers[r.groupId] !== 'silent').map((r) => {
        const a = (answers[r.groupId] ?? {}) as Exclude<Answer, string>
        const cite = CITES[r.groupId]!
        return { name: 'record_assessment', input: { group_id: r.groupId, status: a.status ?? 'open', confidence: a.confidence ?? 'high', rationale: 'Read the code.', finding_details: 'The code shows it.', citations: [{ ...cite, quote: a.quote ?? cite.quote }] } }
      })
      return out.length ? calls(out) : say('Nothing to record.')
    },
  })
}
const factsOf = (over: Partial<Record<Fact, FactValue>> = {}) => ({ ...Object.fromEntries(FACTS.map((f) => [f, 'unknown'])), ...over }) as Record<Fact, FactValue>
function profileModel(facts: Partial<Record<Fact, FactValue>> = { web_ui: 'yes', sql_database: 'yes', soap_or_ws_security: 'no', password_auth: 'yes' }) {
  let n = 0
  const model = new MockLanguageModelV4({ doGenerate: async () => { n++; return calls([{ name: 'record_profile', input: { facts: factsOf(facts), notes: 'An Express reporting application with a Postgres database.' } }]) } })
  return { model, count: () => n }
}
const never = () => new MockLanguageModelV4({ doGenerate: async () => { throw new Error('this model must not be called') } })

let ws: Workspace
beforeAll(async () => {
  ws = await Workspace.fromDirectory(path.join(ROOT, 'eval/sample-app'), { exclude: ['.env*'], maxFileBytes: 400_000 })
})
afterAll(() => ws.dispose())

function input(over: Partial<ScanInput> = {}): ScanInput {
  return {
    workspace: ws, rules, pack, profile: { facts: factsOf(), locked: [], notes: '' }, scope: { kind: 'full' }, depth: 'standard',
    models: { profile: profileModel().model, assess: assessModel(), verify: never() }, budget: { limit: 1_000_000, used: 0 }, workerCount: 4, sleep: async () => {}, ...over,
  }
}
const collect = () => {
  const events: ScanEvent[] = []
  return { events, on: (e: ScanEvent) => { events.push(e) } }
}

describe('planRules', () => {
  it('plans every scannable rule for a full scan, grouped by family', () => {
    const plan = planRules(rules, pack, { kind: 'full' })
    expect(plan.map((p) => [p.family, p.rules.map((r) => r.groupId)])).toEqual([
      ['asd-authentication', [SOAP.groupId]],
      ['asd-input-handling', [SQLI.groupId]],
      ['asd-session-management', [COOKIE.groupId, SECRET.groupId].sort()],
    ])
  })

  it('plans exactly the selected rules', () => {
    expect(planRules(rules, pack, { kind: 'rules', groupIds: [COOKIE.groupId] })).toEqual([{ family: 'asd-session-management', rules: [COOKIE] }])
  })

  it('refuses a selected rule that a scan cannot assess, naming it', () => {
    const attempt = () => planRules(rules, pack, { kind: 'rules', groupIds: [COOKIE.groupId, TRAINING.groupId] })
    expect(attempt).toThrow(NotScannableError)
    expect(attempt).toThrow(new RegExp(TRAINING.groupId))
  })

  it('refuses a selected rule the checklist does not have', () => {
    expect(() => planRules(rules, pack, { kind: 'rules', groupIds: ['V-1'] })).toThrow(/V-1/)
  })

  it('plans rules touched by a change: prior evidence, path hints and never assessed', () => {
    const scope = (changedPaths: string[], neverAssessed: string[] = []) => ({ kind: 'changed' as const, changedPaths, priorEvidencePaths: { [COOKIE.groupId]: ['src/server.ts'] }, neverAssessed })
    const ids = (s: ReturnType<typeof scope>) => planRules(rules, pack, s).flatMap((p) => p.rules.map((r) => r.groupId)).sort()
    expect(ids(scope(['src/server.ts']))).toEqual([COOKIE.groupId])
    expect(ids(scope(['src/reports/routes.ts']))).toEqual([SQLI.groupId])
    expect(ids(scope(['README.md']))).toEqual([])
    expect(ids(scope(['README.md'], [SECRET.groupId, TRAINING.groupId]))).toEqual([SECRET.groupId])
  })
})

describe('runScan', () => {
  it('goes through the phases in order and keeps findings whose citations hold', async () => {
    const c = collect()
    const out = await runScan(input(), c.on)
    expect(c.events.filter((e) => e.kind === 'phase').map((e) => e.phase)).toEqual(['profile', 'applicability', 'assess', 'verify', 'record'])
    expect(out.state).toBe('completed')
    const got = Object.fromEntries(out.assessments.map((a) => [a.groupId, a.status]))
    expect(got).toEqual({ [SQLI.groupId]: 'open', [COOKIE.groupId]: 'open', [SECRET.groupId]: 'open', [SOAP.groupId]: 'not_applicable' })
    expect(out.undetermined).toEqual([])
    expect(out.assessments.find((a) => a.groupId === SQLI.groupId)!.citations[0]).toMatchObject({ path: 'src/reports/reportRepository.ts' })
    expect(out.tokens).toBeGreaterThan(0)
    expect(c.events.filter((e) => e.kind === 'assessment')).toHaveLength(4)
    const last = c.events.filter((e) => e.kind === 'counters').at(-1)!
    expect(last.counters).toMatchObject({ planned: 4, open: 3, notApplicable: 1, undetermined: 0 })
  })

  it('reports how many rules have an answer as each worker finishes, before the results are checked', async () => {
    const c = collect()
    await runScan(input({ workerCount: 1 }), c.on)
    const during = c.events.slice(c.events.findIndex((e) => e.kind === 'phase' && e.phase === 'assess'), c.events.findIndex((e) => e.kind === 'phase' && e.phase === 'verify'))
    const answered = during.flatMap((e) => (e.kind === 'counters' ? [e.counters.answered] : []))
    expect(answered.length).toBeGreaterThan(1)
    expect(answered).toEqual([...answered].sort((a, b) => a - b))
    expect(answered.at(-1)).toBe(4)
    expect(during.flatMap((e) => (e.kind === 'counters' ? [e.counters.tokens] : [])).at(-1)).toBeGreaterThan(0)
    expect(c.events.filter((e) => e.kind === 'counters').at(-1)!.counters).toMatchObject({ answered: 4, assessed: 4 })
  })

  it('gives each worker its family skill, the profile and the rule text as labelled reference data', async () => {
    const track = { now: 0, peak: 0, prompts: [] as string[], systems: [] as string[] }
    await runScan(input({ models: { profile: profileModel().model, assess: assessModel({}, track), verify: never() } }), () => {})
    const session = track.prompts.findIndex((p) => p.includes(COOKIE.groupId))
    expect(track.systems[session]).toContain('SESSION SKILL')
    expect(track.prompts[session]).toContain('reference data')
    expect(track.prompts[session]).toContain(COOKIE.title.slice(0, 40))
    expect(track.prompts[session]).toContain('An Express reporting application')
    expect(track.prompts[session]).not.toContain(SQLI.groupId)
  })

  it('learns the facts from the profile phase but never overwrites a locked one', async () => {
    const out = await runScan(input({ profile: { facts: factsOf({ soap_or_ws_security: 'yes', web_ui: 'no' }), locked: ['soap_or_ws_security'], notes: '' } }), () => {})
    expect(out.profileFacts.soap_or_ws_security).toBe('yes')
    expect(out.profileFacts.web_ui).toBe('yes')
    expect(out.profileNotes).toContain('Express')
    // The locked fact says SOAP is used, so the rule is assessed rather than set aside.
    expect(out.assessments.find((a) => a.groupId === SOAP.groupId)?.status).not.toBe('not_applicable')
  })

  it('marks a rule not applicable from a fact without asking the assess model', async () => {
    const c = collect()
    const out = await runScan(input({ scope: { kind: 'rules', groupIds: [SOAP.groupId] }, profile: { facts: factsOf({ soap_or_ws_security: 'no' }), locked: ['soap_or_ws_security'], notes: 'Saved.' }, models: { profile: never(), assess: never(), verify: never() } }), c.on)
    expect(out.assessments).toHaveLength(1)
    expect(out.assessments[0]).toMatchObject({ groupId: SOAP.groupId, status: 'not_applicable', confidence: 'high', citations: [] })
    expect(out.assessments[0]!.findingDetails).toMatch(/SOAP|WS-Security/i)
    expect(out.assessments[0]!.rationale).toContain('soap_or_ws_security')
  })

  it('assesses a rule normally when the fact it depends on is unknown', async () => {
    const out = await runScan(input({ scope: { kind: 'rules', groupIds: [SOAP.groupId] }, profile: { facts: factsOf({ web_ui: 'yes' }), locked: [], notes: 'Saved.' }, models: { profile: never(), assess: assessModel({ [SOAP.groupId]: 'silent' }), verify: never() } }), () => {})
    expect(out.undetermined).toEqual([SOAP.groupId])
  })

  it('makes a finding with a wrong quote undetermined', async () => {
    const c = collect()
    const out = await runScan(input({ models: { profile: profileModel().model, assess: assessModel({ [SQLI.groupId]: { quote: 'db.query(sql, [region])' } }), verify: never() } }), c.on)
    const a = out.assessments.find((x) => x.groupId === SQLI.groupId)!
    expect(a.status).toBe('undetermined')
    expect(out.undetermined).toEqual([SQLI.groupId])
    expect(out.reasons[SQLI.groupId]).toBe('no_evidence')
    expect(c.events.find((e) => e.kind === 'assessment' && e.assessment.groupId === SQLI.groupId)).toMatchObject({ dropped: 1 })
    expect(out.state).toBe('completed')
  })

  it('leaves the rules of a failed worker undetermined and still completes', async () => {
    const out = await runScan(input({ models: { profile: profileModel().model, assess: assessModel({ [COOKIE.groupId]: 'throw' }), verify: never() } }), () => {})
    expect(out.state).toBe('completed')
    expect(out.undetermined.sort()).toEqual([COOKIE.groupId, SECRET.groupId].sort())
    expect(out.reasons[COOKIE.groupId]).toBe('provider_error')
    expect(out.modelFailures).toEqual([{ role: 'assess', error: 'upstream timed out', status: undefined }])
    expect(out.assessments.find((a) => a.groupId === SQLI.groupId)!.status).toBe('open')
  })

  it('records a rule the model never answered as undetermined', async () => {
    const out = await runScan(input({ models: { profile: profileModel().model, assess: assessModel({ [SECRET.groupId]: 'silent' }), verify: never() } }), () => {})
    expect(out.undetermined).toEqual([SECRET.groupId])
    expect(out.reasons[SECRET.groupId]).toBe('no_answer')
  })

  it('records a rule as a malformed reply when the model keeps sending an answer that does not fit', async () => {
    const out = await runScan(input({ scope: { kind: 'rules', groupIds: [SQLI.groupId] }, profile: { facts: factsOf(), locked: [], notes: 'Saved.' }, models: { profile: never(), assess: assessModel({ [SQLI.groupId]: { status: 'probably fine' } }), verify: never() }, maxSteps: 3 }), () => {})
    expect(out.undetermined).toEqual([SQLI.groupId])
    expect(out.reasons[SQLI.groupId]).toBe('malformed_reply')
  })

  it('stops when the budget is spent and keeps what it has', async () => {
    const out = await runScan(input({ budget: { limit: 1, used: 0 }, profile: { facts: factsOf({ soap_or_ws_security: 'no' }), locked: [], notes: '' } }), () => {})
    expect(out.state).toBe('budget_exhausted')
    expect(out.assessments.find((a) => a.groupId === SOAP.groupId)?.status).toBe('not_applicable')
    expect(out.undetermined.sort()).toEqual([COOKIE.groupId, SECRET.groupId, SQLI.groupId].sort())
    expect(out.reasons[SQLI.groupId]).toBe('budget')
  })

  it('runs no more workers at once than the worker count', async () => {
    const track = { now: 0, peak: 0, prompts: [] as string[], systems: [] as string[] }
    const wide: Pack = { ...pack, overlay: new Map([...pack.overlay].map(([k, v], i) => [k, { ...v, family: ['asd-input-handling', 'asd-session-management', 'asd-authentication', 'asd-development-process'][i % 4]!, methods: ['code'], notApplicableWhen: undefined }])) }
    await runScan(input({ pack: wide, workerCount: 2, models: { profile: profileModel().model, assess: assessModel({}, track), verify: never() } }), () => {})
    expect(track.prompts.length).toBeGreaterThanOrEqual(4)
    expect(track.peak).toBe(2)
  })

  it('splits a family of more than 12 rules into workers of 12', async () => {
    const many = all.slice(0, 30)
    const big: Pack = { ...pack, overlay: new Map(many.map((r) => [r.stigId, { family: 'asd-input-handling', methods: ['code' as const] }])) }
    const c = collect()
    const out = await runScan(input({ rules: many, pack: big, models: { profile: profileModel().model, assess: new MockLanguageModelV4({ doGenerate: async () => say('I have nothing.') }), verify: never() } }), c.on)
    const workers = new Set(c.events.filter((e) => e.kind === 'worker' && e.worker.startsWith('asd-input-handling')).map((e) => (e as { worker: string }).worker))
    expect([...workers].sort()).toEqual(['asd-input-handling 1', 'asd-input-handling 2', 'asd-input-handling 3'])
    expect(out.undetermined).toHaveLength(30)
  })

  it('skips the profile model for selected rules when a profile is saved, and runs one worker for one rule', async () => {
    const track = { now: 0, peak: 0, prompts: [] as string[], systems: [] as string[] }
    const c = collect()
    const out = await runScan(input({ scope: { kind: 'rules', groupIds: [COOKIE.groupId] }, profile: { facts: factsOf({ web_ui: 'yes' }), locked: [], notes: 'Saved earlier.' }, models: { profile: never(), assess: assessModel({}, track), verify: never() } }), c.on)
    expect(out.assessments.map((a) => a.groupId)).toEqual([COOKIE.groupId])
    expect(track.prompts).toHaveLength(1)
    expect(new Set(c.events.filter((e) => e.kind === 'worker').map((e) => (e as { worker: string }).worker))).toEqual(new Set(['asd-session-management']))
  })

  it('skips the profile model in a full scan when the saved profile was read from this same commit', async () => {
    const saved = { facts: factsOf({ web_ui: 'yes', soap_or_ws_security: 'no' }), locked: [], notes: 'Saved earlier.' }
    const out = await runScan(input({ profile: saved, profileCurrent: true, models: { profile: never(), assess: assessModel(), verify: never() } }), () => {})
    expect(out.assessments.find((a) => a.groupId === SOAP.groupId)?.status).toBe('not_applicable')
    expect(out.profileNotes).toBe('')
    // Without a saved profile there is nothing to reuse, whatever the caller says.
    const p = profileModel()
    await runScan(input({ profileCurrent: true, models: { profile: p.model, assess: assessModel(), verify: never() } }), () => {})
    expect(p.count()).toBe(1)
  })

  it('profiles first for selected rules when no profile is saved', async () => {
    const p = profileModel()
    await runScan(input({ scope: { kind: 'rules', groupIds: [COOKIE.groupId] }, models: { profile: p.model, assess: assessModel(), verify: never() } }), () => {})
    expect(p.count()).toBe(1)
  })

  it('carries on with the saved facts when the profile model fails', async () => {
    const out = await runScan(input({ models: { profile: new MockLanguageModelV4({ doGenerate: async () => { throw new Error('profile model is down') } }), assess: assessModel(), verify: never() } }), () => {})
    expect(out.state).toBe('completed')
    expect(out.modelFailures[0]).toMatchObject({ role: 'profile' })
    expect(out.assessments.filter((a) => a.status === 'open')).toHaveLength(3)
  })

  it('in a deep scan lowers confidence one step when the verify model refutes the finding', async () => {
    const seen: string[] = []
    const verify = new MockLanguageModelV4({ doGenerate: async (o) => { const t = JSON.stringify(o.prompt); seen.push(t); return say(JSON.stringify({ refuted: t.includes(SQLI.groupId), reason: 'The value is validated upstream.' })) } })
    const out = await runScan(input({ depth: 'deep', models: { profile: profileModel().model, assess: assessModel({ [COOKIE.groupId]: { confidence: 'low' } }), verify } }), () => {})
    expect(out.assessments.find((a) => a.groupId === SQLI.groupId)).toMatchObject({ status: 'open', confidence: 'medium' })
    expect(out.assessments.find((a) => a.groupId === SQLI.groupId)!.rationale).toContain('validated upstream')
    expect(out.assessments.find((a) => a.groupId === SECRET.groupId)!.confidence).toBe('high')
    expect(out.assessments.find((a) => a.groupId === COOKIE.groupId)!.confidence).toBe('low')
    expect(seen).toHaveLength(3) // not asked about the rule set aside as not applicable
    expect(seen.find((t) => t.includes(SQLI.groupId))).toContain('FROM reports WHERE region')
  })

  it('in a standard scan still has a second model review Not a finding on a CAT I rule', async () => {
    expect(SQLI.severity).toBe('high')
    expect(COOKIE.severity).not.toBe('high')
    const seen: string[] = []
    const verify = new MockLanguageModelV4({ doGenerate: async (o) => { seen.push(JSON.stringify(o.prompt)); return say(JSON.stringify({ refuted: false, reason: 'The evidence supports it.' })) } })
    const out = await runScan(input({ models: { profile: profileModel().model, assess: assessModel({ [SQLI.groupId]: { status: 'not_a_finding' }, [COOKIE.groupId]: { status: 'not_a_finding' } }), verify } }), () => {})
    expect(seen).toHaveLength(1)
    expect(seen[0]).toContain(SQLI.groupId)
    expect(out.verify).toEqual({ [SQLI.groupId]: { ran: true, agreed: true } })
    expect(out.assessments.find((a) => a.groupId === SQLI.groupId)).toMatchObject({ status: 'not_a_finding', confidence: 'high' })
  })

  it('reviews a rule a team raised to CAT I the same way, and records a disagreement', async () => {
    const verify = new MockLanguageModelV4({ doGenerate: async () => say(JSON.stringify({ refuted: true, reason: 'The flag is only set in one of two places.' })) })
    const out = await runScan(input({ scope: { kind: 'rules', groupIds: [COOKIE.groupId] }, treatAsCatI: [COOKIE.groupId], profile: { facts: factsOf(), locked: [], notes: 'Saved.' }, models: { profile: never(), assess: assessModel({ [COOKIE.groupId]: { status: 'not_a_finding' } }), verify } }), () => {})
    expect(out.verify).toEqual({ [COOKIE.groupId]: { ran: true, agreed: false } })
    expect(out.assessments[0]).toMatchObject({ status: 'not_a_finding', confidence: 'medium' })
  })

  it('records that the second review did not run when its model fails', async () => {
    const verify = new MockLanguageModelV4({ doGenerate: async () => { throw new Error('verify model is down') } })
    const out = await runScan(input({ scope: { kind: 'rules', groupIds: [SQLI.groupId] }, profile: { facts: factsOf(), locked: [], notes: 'Saved.' }, models: { profile: never(), assess: assessModel({ [SQLI.groupId]: { status: 'not_a_finding' } }), verify } }), () => {})
    expect(out.verify).toEqual({ [SQLI.groupId]: { ran: false, agreed: false } })
    expect(out.modelFailures).toMatchObject([{ role: 'verify' }])
    expect(out.assessments[0]!.status).toBe('not_a_finding')
  })

  it('does not ask the verify model in a standard scan', async () => {
    const out = await runScan(input(), () => {})
    expect(out.state).toBe('completed')
  })

  it('stops when aborted and reports what was done', async () => {
    const stop = new AbortController()
    const out = await runScan(input({ signal: stop.signal }), (e) => { if (e.kind === 'phase' && e.phase === 'assess') stop.abort() })
    expect(out.state).toBe('stopped')
    expect(out.assessments.every((a) => a.status === 'not_applicable' || a.status === 'undetermined')).toBe(true)
  })

  it('reports each answer the moment a worker records it, before any check', async () => {
    const c = collect()
    await runScan(input(), c.on)
    const answers = c.events.filter((e) => e.kind === 'answer')
    expect(answers.map((e) => e.assessment.groupId).sort()).toEqual([COOKIE.groupId, SECRET.groupId, SQLI.groupId].sort())
    expect(c.events.findIndex((e) => e.kind === 'answer')).toBeLessThan(c.events.findIndex((e) => e.kind === 'phase' && e.phase === 'verify'))
  })

  it('does not ask again about rules answered before the scan was cut off', async () => {
    const track = { now: 0, peak: 0, prompts: [] as string[], systems: [] as string[] }
    const kept = { groupId: SQLI.groupId, status: 'open' as const, confidence: 'high' as const, rationale: 'Read before the restart.', findingDetails: 'Concatenated SQL.', citations: [{ path: CITES[SQLI.groupId]!.path, startLine: CITES[SQLI.groupId]!.start_line, endLine: CITES[SQLI.groupId]!.end_line, quote: CITES[SQLI.groupId]!.quote }] }
    const out = await runScan(input({ answered: [kept], models: { profile: profileModel().model, assess: assessModel({}, track), verify: never() } }), () => {})
    expect(track.prompts.some((p) => p.includes(`<rule id=\\"${SQLI.groupId}\\"`))).toBe(false)
    expect(out.assessments.find((a) => a.groupId === SQLI.groupId)).toMatchObject({ status: 'open', rationale: 'Read before the restart.' })
    expect(out.undetermined).toEqual([])
  })

  it('reports where the tokens went, by phase and by kind', async () => {
    const c = collect()
    await runScan(input(), c.on)
    const last = c.events.filter((e) => e.kind === 'counters').at(-1)!
    expect(last.counters.tokenDetail).toEqual({ profile: 100, assess: 200, verify: 0, input: 150, cachedInput: 0, output: 150, reasoning: 0 })
  })

  it('counts tokens against the shared budget', async () => {
    const budget = { limit: 1_000_000, used: 0 }
    const out = await runScan(input({ budget }), () => {})
    expect(budget.used).toBe(out.tokens)
    expect(out.tokens).toBe(300) // one profile step and two workers, 100 tokens each; the third family's only rule was set aside
  })
})

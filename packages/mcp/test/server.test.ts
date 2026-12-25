import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, test, vi } from 'vitest'
import { AstraApiError, AstraClient } from '../src/client'
import { TOOL_NAMES, WRITING_TOOLS, createServer, type Api } from '../src/server'

const REPO = '0198c0de-0000-7000-8000-000000000001'
const LIST = '0198c0de-0000-7000-8000-000000000002'
const ITEM = '0198c0de-0000-7000-8000-000000000003'

const SCAN = '0198c0de-0000-7000-8000-000000000004'
const scan = { id: SCAN, repositoryId: REPO, trigger: 'manual', state: 'completed', phase: 'record', scope: { kind: 'rules', groupIds: ['V-222576', 'V-222577'] }, depth: 'standard', ref: 'main', commitSha: 'abc', counters: { planned: 2, assessed: 2, tokenDetail: { input: 1 } }, tokensUsed: 900, tokenBudget: 1000, error: null, agentName: null, startedByName: 'R. Alvarez', createdAt: '2026-12-24T00:00:00Z', finishedAt: '2026-12-24T00:01:00Z' }

interface Call { method: 'GET' | 'POST'; path: string; query?: Record<string, string | undefined>; body?: unknown }
function fakeApi(over: Partial<Record<string, unknown>> = {}) {
  const calls: Call[] = []
  const answers: Record<string, unknown> = {
    'GET /api/repositories': [{ id: REPO, fullPath: 'acme/payments', teamName: 'Payments', role: 'reviewer' }, { id: 'other', fullPath: 'acme/web', teamName: 'Web', role: 'viewer' }],
    'GET /api/checklists': [{ id: LIST, state: 'active', version: 6, release: 5 }, { id: 'old', state: 'archived', version: 6, release: 4 }],
    [`GET /api/checklists/${LIST}/summary`]: { total: 286, checklist: { id: LIST }, counts: { high: { open: 1, not_reviewed: 30 }, medium: { open: 2, not_reviewed: 240 }, low: { open: 0, not_reviewed: 13 } }, reviews: { overdue: 0, dueSoon: 0, flagged: 0 }, strip: [], upgrade: null },
    [`GET /api/checklists/${LIST}/items`]: [{ id: ITEM, groupId: 'V-222576', stigId: 'APSC-DV-002210', title: 'Cookies', severity: 'medium', status: 'open', proposal: null }],
    [`GET /api/items/${ITEM}`]: { id: ITEM, groupId: 'V-222576', status: 'open', evidence: [], events: Array.from({ length: 25 }, (_, n) => ({ id: `e${n}` })) },
    'GET /api/library': { versions: [{ id: 'v65', slug: 'asd', title: 'Application Security and Development', version: 6, release: 5, ruleCount: 286 }], checks: [{ id: 'c' }], sources: ['disa'] },
    'GET /api/library/rules': { version: { id: 'v65', version: 6, release: 5 }, rules: Array.from({ length: 120 }, (_, n) => ({ groupId: `V-${n}`, stigId: 'S', severity: 'medium', family: 'f', title: 'Cookies', ccis: [] })) },
    'GET /api/library/rules/V-222576': { groupId: 'V-222576', checkText: 'Check the cookie flags.', fixText: 'Set HttpOnly.', family: 'asd-session-management', methods: ['code'], scannable: true },
    'POST /api/proposals': { outcome: 'proposed', proposalId: 'p-1', scanId: 'scan-1', commit: 'abc', message: 'Proposed. A reviewer decides whether to accept it.' },
    'GET /api/library/skills/asd-session-management': { name: 'asd-session-management', text: '# Sessions' },
    'POST /api/scans': { id: SCAN },
    'GET /api/scans/options': { ready: true, notReadyReason: null, models: { profile: 'Model A', assess: 'Model A', verify: 'Model B' }, defaultTokenBudget: 200_000, rules: [{ groupId: 'V-222576', evaluated: true }, { groupId: 'V-222577', evaluated: true }, { groupId: 'V-222578', evaluated: false }] },
    [`POST /api/scans/${SCAN}/stop`]: { ok: true },
    'GET /api/scans': [scan, { ...scan, id: 'review', trigger: 'agent', agentName: 'Some agent' }],
    [`GET /api/scans/${SCAN}`]: { ...scan, proposals: [{ groupId: 'V-222576', status: 'open', confidence: 'high', state: 'pending' }], summary: { proposals: 1, undetermined: ['V-222577'], reasons: { 'V-222577': 'budget' } } },
    ...over,
  }
  const answer = (key: string) => {
    const a = answers[key]
    if (a instanceof Error) throw a
    if (a === undefined) throw new AstraApiError(404, 'Not found.')
    return a
  }
  const api: Api = {
    get: async (path, query) => { calls.push({ method: 'GET', path, query }); return answer(`GET ${path}`) as never },
    post: async (path, body) => { calls.push({ method: 'POST', path, body }); return answer(`POST ${path}`) as never },
    link: (path) => `https://astra.test${path}`,
  }
  return { api, calls }
}

async function connect(api: Api) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = createServer(api)
  const client = new Client({ name: 'test', version: '1.0.0' })
  await Promise.all([server.connect(a), client.connect(b)])
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { type: string; text: string }[] }
    const text = r.content.map((c) => c.text).join('\n')
    let json: unknown = null
    try { json = JSON.parse(text) } catch { /* an error message */ }
    return { isError: r.isError === true, text, json }
  }
  return { client, call }
}

test('the server offers exactly its tools, and none of them can set or accept a status', async () => {
  const { client } = await connect(fakeApi().api)
  const names = (await client.listTools()).tools.map((t) => t.name).sort()
  expect(names).toEqual(['get_checklist_summary', 'get_item', 'get_review_method', 'get_rule', 'get_scan', 'list_benchmarks', 'list_items', 'list_scans', 'propose_status', 'search_rules', 'start_scan', 'stop_scan'])
  expect(names).toEqual([...TOOL_NAMES].sort())
  for (const n of names) expect(n).not.toMatch(/set|accept|decide|approve/)
})

test('only the tools that change something are not marked read-only', async () => {
  const { client } = await connect(fakeApi().api)
  for (const t of (await client.listTools()).tools) {
    expect(t.description!.length).toBeGreaterThan(20)
    expect(t.annotations?.readOnlyHint).toBe(!WRITING_TOOLS.includes(t.name))
  }
})

test('get_rule returns the rule text and how the pack checks it', async () => {
  const { api, calls } = fakeApi()
  const { call } = await connect(api)
  const r = await call('get_rule', { groupId: 'V-222576' })
  expect(r.isError).toBe(false)
  expect(r.json).toMatchObject({ checkText: 'Check the cookie flags.', family: 'asd-session-management', methods: ['code'] })
  expect(calls).toEqual([{ method: 'GET', path: '/api/library/rules/V-222576', query: { versionId: undefined } }])
})

test('list_benchmarks returns the versions only', async () => {
  const { call } = await connect(fakeApi().api)
  expect((await call('list_benchmarks')).json).toEqual([{ versionId: 'v65', benchmark: 'asd', title: 'Application Security and Development', release: 'V6R5', ruleCount: 286 }])
})

test('search_rules passes its filters through', async () => {
  const { api, calls } = fakeApi()
  const { call } = await connect(api)
  await call('search_rules', { query: 'cookie', category: 'CAT I', cci: 'CCI-001664', family: 'asd-session-management' })
  expect(calls[0]).toEqual({ method: 'GET', path: '/api/library/rules', query: { q: 'cookie', severity: 'high', cci: 'CCI-001664', family: 'asd-session-management', versionId: undefined } })
})

test('a repository is named by its path, and its active checklist is the one read', async () => {
  const { api, calls } = fakeApi()
  const { call } = await connect(api)
  const r = await call('get_checklist_summary', { repository: 'acme/payments' })
  expect(r.json).toMatchObject({ repository: 'acme/payments', benchmark: 'V6R5', total: 286, byStatus: { open: 3, not_reviewed: 283 }, byCategory: { 'CAT I': { open: 1, not_reviewed: 30 } }, waitingForAPerson: 1, url: `https://astra.test/repos/${REPO}` })
  expect(calls.map((c) => c.path)).toEqual(['/api/repositories', '/api/checklists', `/api/checklists/${LIST}/summary`, `/api/checklists/${LIST}/items`, '/api/scans/options'])
  expect(r.json).toMatchObject({ notEvaluated: 1, scans: { ready: true, models: { assess: 'Model A', verify: 'Model B' }, tokenLimit: 200_000 } })
  expect(calls[1]!.query).toEqual({ repositoryId: REPO })
})

test('a repository the token cannot see is refused by name, with the ones it can see', async () => {
  const { call } = await connect(fakeApi().api)
  const r = await call('get_checklist_summary', { repository: 'acme/secret' })
  expect(r.isError).toBe(true)
  expect(r.text).toContain('acme/secret')
  expect(r.text).toContain('acme/payments')
})

test('list_items filters by status, category and pending proposal', async () => {
  const { api, calls } = fakeApi()
  const { call } = await connect(api)
  const r = await call('list_items', { repository: REPO, status: ['open', 'not_reviewed'], category: ['CAT I', 'CAT II'], pendingProposal: true })
  expect(r.json).toEqual({ total: 1, items: [{ groupId: 'V-222576', stigId: 'APSC-DV-002210', category: 'CAT II', status: 'open', title: 'Cookies' }] })
  expect(calls.at(-2)).toEqual({ method: 'GET', path: `/api/checklists/${LIST}/items`, query: { status: 'open,not_reviewed', severity: 'high,medium', proposed: '1' } })
})

test('list_items tells a rule nobody evaluated from one a scan could not decide', async () => {
  const row = (groupId: string) => ({ id: groupId, groupId, stigId: 'S', title: 'T', severity: 'medium', status: 'not_reviewed', needsDecision: false, needsRereview: false, proposal: null })
  const { call } = await connect(fakeApi({ [`GET /api/checklists/${LIST}/items`]: [row('V-222577'), row('V-222578')] }).api)
  const all = (await call('list_items', { repository: REPO })).json as { items: Record<string, unknown>[] }
  expect(all.items.map((i) => [i.groupId, i.evaluatedBefore])).toEqual([['V-222577', true], ['V-222578', undefined]])
  expect((await call('list_items', { repository: REPO, notEvaluated: true })).json).toMatchObject({ total: 1, items: [{ groupId: 'V-222578' }] })
})

test('get_item finds the item by its rule ID', async () => {
  const { api, calls } = fakeApi()
  const { call } = await connect(api)
  expect((await call('get_item', { repository: 'acme/payments', groupId: 'V-222576' })).json).toMatchObject({ id: ITEM, status: 'open' })
  expect(calls.at(-2)!.query).toEqual({ q: 'V-222576' })
  const missing = await call('get_item', { repository: 'acme/payments', groupId: 'V-111111' })
  expect(missing.isError).toBe(true)
})

test('propose_status posts a proposal and returns its ID', async () => {
  const { api, calls } = fakeApi()
  const { call } = await connect(api)
  const citation = { path: 'src/session.ts', startLine: 2, endLine: 2, quote: 'httpOnly: false,' }
  const r = await call('propose_status', { repository: 'acme/payments', groupId: 'V-222576', status: 'open', confidence: 'high', rationale: 'Readable by scripts.', findingDetails: 'httpOnly is false.', citations: [citation], ref: 'main' })
  expect(r.isError).toBe(false)
  expect(r.json).toMatchObject({ outcome: 'proposed', proposalId: 'p-1' })
  expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/proposals', body: { repositoryId: REPO, ref: 'main', agent: 'test', reviewId: expect.stringMatching(/^[0-9a-f-]{36}$/), assessment: { groupId: 'V-222576', status: 'open', confidence: 'high', rationale: 'Readable by scripts.', findingDetails: 'httpOnly is false.', citations: [citation] } } })
})

test('a refused proposal comes back as an error with the reason for each citation', async () => {
  const { api } = fakeApi({ 'POST /api/proposals': new AstraApiError(422, 'A citation does not match the code at that commit. Nothing was proposed.', { citations: [{ path: 'src/session.ts', startLine: 2, reason: 'quote_mismatch' }] }) })
  const { call } = await connect(api)
  const r = await call('propose_status', { repository: REPO, groupId: 'V-222576', status: 'open', confidence: 'high', rationale: '', findingDetails: '', citations: [{ path: 'src/session.ts', startLine: 2, endLine: 2, quote: 'x' }] })
  expect(r.isError).toBe(true)
  expect(r.text).toContain('Nothing was proposed')
  expect(r.text).toContain('src/session.ts line 2: the quote is not on those lines')
})

test('propose_status refuses a status that is not an answer', async () => {
  const { api, calls } = fakeApi()
  const { call } = await connect(api)
  const r = await call('propose_status', { repository: REPO, groupId: 'V-222576', status: 'not_reviewed', confidence: 'high', rationale: '', findingDetails: '', citations: [] })
  expect(r.isError).toBe(true)
  expect(calls).toEqual([])
})

test('the client sends the token as a bearer header and reports the server\'s own message', async () => {
  const seen: { url: string; init: RequestInit }[] = []
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), init: init! })
    if (String(url).includes('/missing')) return new Response(JSON.stringify({ statusMessage: 'Not found.', data: { a: 1 } }), { status: 404, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  const client = new AstraClient({ url: 'https://astra.example/base/', token: 'astra_secret', fetch: fetcher })
  expect(await client.get('/api/library/rules', { q: 'two words', versionId: undefined })).toEqual({ ok: true })
  expect(seen[0]!.url).toBe('https://astra.example/base/api/library/rules?q=two+words')
  expect(new Headers(seen[0]!.init.headers).get('authorization')).toBe('Bearer astra_secret')
  await client.post('/api/proposals', { a: 1 })
  expect(seen[1]!.init).toMatchObject({ method: 'POST', body: '{"a":1}' })
  const err = await client.get('/missing').catch((e: unknown) => e)
  expect(err).toBeInstanceOf(AstraApiError)
  expect(err).toMatchObject({ status: 404, message: 'Not found.', data: { a: 1 } })
  expect(String(err)).not.toContain('astra_secret')
})

test('the client explains a token that does not work and a server that cannot be reached', async () => {
  const unauthorized = new AstraClient({ url: 'https://astra.example', token: 't', fetch: (async () => new Response('{}', { status: 401 })) as typeof fetch })
  await expect(unauthorized.get('/api/library')).rejects.toThrow(/token/i)
  const down = new AstraClient({ url: 'https://astra.example', token: 't', fetch: (async () => { throw new TypeError('fetch failed') }) as typeof fetch })
  await expect(down.get('/api/library')).rejects.toThrow(/could not be reached/i)
})

test('long lists come in pages that say how to go on, and a long history is shortened', async () => {
  const { call } = await connect(fakeApi().api)
  const first = (await call('search_rules')).json as { total: number; rules: unknown[]; nextOffset: number }
  expect(first).toMatchObject({ release: 'V6R5', total: 120, nextOffset: 50 })
  expect(first.rules).toHaveLength(50)
  const last = (await call('search_rules', { limit: 100, offset: 100 })).json as { rules: unknown[]; nextOffset?: number }
  expect(last.rules).toHaveLength(20)
  expect(last.nextOffset).toBeUndefined()
  const item = (await call('get_item', { repository: REPO, groupId: 'V-222576' })).json as { events: { id: string }[]; olderEventsLeftOut: number }
  expect(item.events.at(-1)).toEqual({ id: 'e24' })
  expect(item).toMatchObject({ olderEventsLeftOut: 5, events: { length: 20 } })
})

test('everything one session proposes carries the same review ID, and another session has its own', async () => {
  const { api, calls } = fakeApi()
  const one = await connect(api)
  const two = await connect(api)
  const args = { repository: REPO, groupId: 'V-222576', status: 'not_applicable', confidence: 'high', rationale: '', findingDetails: '', citations: [] }
  const made = await one.call('propose_status', args)
  await one.call('propose_status', args)
  await two.call('propose_status', args)
  const ids = calls.filter((c) => c.method === 'POST').map((c) => (c.body as { reviewId: string }).reviewId)
  expect(ids[0]).toBe(ids[1])
  expect(ids[2]).not.toBe(ids[0])
  expect(made.json).toMatchObject({ reviewUrl: `https://astra.test/repos/${REPO}/scans/scan-1` })
})

test('get_review_method returns the method, with what differs for an outside agent', async () => {
  const { call } = await connect(fakeApi().api)
  const r = await call('get_review_method', { family: 'asd-session-management' })
  expect(r.text).toContain('# Sessions')
  expect(r.text).toContain('propose_status')
  expect((await call('get_review_method', { family: '../secrets' })).isError).toBe(true)
})

test('start_scan needs a clear scope, and get_scan reports what came out', async () => {
  const { api, calls } = fakeApi()
  const { call } = await connect(api)
  expect((await call('start_scan', { repository: REPO })).isError).toBe(true)
  expect((await call('start_scan', { repository: REPO, scope: 'rules' })).text).toContain('Nothing was started')
  expect((await call('start_scan', { repository: REPO, scope: 'full', groupIds: ['V-222576'] })).text).toContain('Nothing was started')
  expect(calls).toEqual([])
  const started = await call('start_scan', { repository: 'acme/payments', scope: 'rules', groupIds: ['V-222576'], tokenLimit: 20_000 })
  expect(started.json).toMatchObject({ scanId: SCAN, models: { assess: 'Model A' }, url: `https://astra.test/repos/${REPO}/scans/${SCAN}` })
  expect(calls.at(-1)).toMatchObject({ path: '/api/scans', body: { repositoryId: REPO, scope: ['V-222576'], tokenBudget: 20_000, agent: 'test' } })
  expect((await call('get_scan', { scanId: SCAN })).json).toMatchObject({ finished: true, result: { proposals: 1, undecided: 1 }, proposals: [{ groupId: 'V-222576' }], undecided: [{ groupId: 'V-222577', reason: 'budget' }], progress: { planned: 2, assessed: 2 } })
  expect((await call('list_scans', { repository: REPO })).json).toMatchObject([{ kind: 'scan' }, { kind: 'agent_review', agent: 'Some agent' }])
  expect((await call('stop_scan', { scanId: SCAN })).isError).toBe(false)
})

test('a web page in place of an answer, an unreachable server and a silent one are each explained', async () => {
  const client = (fetcher: typeof fetch, timeoutMs?: number) => new AstraClient({ url: 'https://astra.test/', token: 't', fetch: fetcher, timeoutMs })
  await expect(client(async () => new Response('<html>Sign in</html>')).get('/api/library')).rejects.toThrow(/web page/)
  await expect(client(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }).get('/api/library')).rejects.toThrow(/ECONNREFUSED/)
  const silent = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_, no) => init!.signal!.addEventListener('abort', () => no(init!.signal!.reason))))
  await expect(client(silent as never, 20).get('/api/library')).rejects.toThrow(/did not answer/)
})

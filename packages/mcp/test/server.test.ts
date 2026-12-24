import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect, test } from 'vitest'
import { AstraApiError, AstraClient } from '../src/client'
import { TOOL_NAMES, createServer, type Api } from '../src/server'

const REPO = '0198c0de-0000-7000-8000-000000000001'
const LIST = '0198c0de-0000-7000-8000-000000000002'
const ITEM = '0198c0de-0000-7000-8000-000000000003'

interface Call { method: 'GET' | 'POST'; path: string; query?: Record<string, string | undefined>; body?: unknown }
function fakeApi(over: Partial<Record<string, unknown>> = {}) {
  const calls: Call[] = []
  const answers: Record<string, unknown> = {
    'GET /api/repositories': [{ id: REPO, fullPath: 'acme/payments', teamName: 'Payments', role: 'reviewer' }, { id: 'other', fullPath: 'acme/web', teamName: 'Web', role: 'viewer' }],
    'GET /api/checklists': [{ id: LIST, state: 'active', version: 6, release: 5 }, { id: 'old', state: 'archived', version: 6, release: 4 }],
    [`GET /api/checklists/${LIST}/summary`]: { total: 286, byStatus: { open: 3 } },
    [`GET /api/checklists/${LIST}/items`]: [{ id: ITEM, groupId: 'V-222576', stigId: 'APSC-DV-002210', title: 'Cookies', severity: 'medium', status: 'open', proposal: null }],
    [`GET /api/items/${ITEM}`]: { id: ITEM, groupId: 'V-222576', status: 'open', evidence: [], history: [] },
    'GET /api/library': { versions: [{ id: 'v65', slug: 'asd', title: 'Application Security and Development', version: 6, release: 5, ruleCount: 286 }], checks: [{ id: 'c' }], sources: ['disa'] },
    'GET /api/library/rules': { version: { id: 'v65' }, rules: [{ groupId: 'V-222576', title: 'Cookies' }] },
    'GET /api/library/rules/V-222576': { groupId: 'V-222576', checkText: 'Check the cookie flags.', fixText: 'Set HttpOnly.', family: 'asd-session-management', methods: ['code'], scannable: true },
    'POST /api/proposals': { outcome: 'proposed', proposalId: 'p-1', commit: 'abc', message: 'Proposed. A reviewer decides whether to accept it.' },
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

test('the server offers exactly the seven tools, and none of them can set or accept a status', async () => {
  const { client } = await connect(fakeApi().api)
  const names = (await client.listTools()).tools.map((t) => t.name).sort()
  expect(names).toEqual(['get_checklist_summary', 'get_item', 'get_rule', 'list_benchmarks', 'list_items', 'propose_status', 'search_rules'])
  expect(names).toEqual([...TOOL_NAMES].sort())
  for (const n of names) expect(n).not.toMatch(/set|accept|decide|approve/)
})

test('every tool but propose_status is marked read-only', async () => {
  const { client } = await connect(fakeApi().api)
  for (const t of (await client.listTools()).tools) {
    expect(t.description!.length).toBeGreaterThan(20)
    expect(t.annotations?.readOnlyHint).toBe(t.name !== 'propose_status')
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
  expect((await call('list_benchmarks')).json).toEqual([{ id: 'v65', slug: 'asd', title: 'Application Security and Development', version: 6, release: 5, ruleCount: 286 }])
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
  expect(r.json).toMatchObject({ repository: 'acme/payments', benchmark: 'V6R5', total: 286 })
  expect(calls.map((c) => c.path)).toEqual(['/api/repositories', '/api/checklists', `/api/checklists/${LIST}/summary`])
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
  expect(r.json).toHaveLength(1)
  expect(calls.at(-1)).toEqual({ method: 'GET', path: `/api/checklists/${LIST}/items`, query: { status: 'open,not_reviewed', severity: 'high,medium', proposed: '1' } })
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
  expect(calls.at(-1)).toEqual({ method: 'POST', path: '/api/proposals', body: { repositoryId: REPO, ref: 'main', assessment: { groupId: 'V-222576', status: 'open', confidence: 'high', rationale: 'Readable by scripts.', findingDetails: 'httpOnly is false.', citations: [citation] } } })
})

test('a refused proposal comes back as an error with the reason for each citation', async () => {
  const { api } = fakeApi({ 'POST /api/proposals': new AstraApiError(422, 'A citation does not match the code at that commit. Nothing was proposed.', { citations: [{ path: 'src/session.ts', startLine: 2, reason: 'quote_mismatch' }] }) })
  const { call } = await connect(api)
  const r = await call('propose_status', { repository: REPO, groupId: 'V-222576', status: 'open', confidence: 'high', rationale: '', findingDetails: '', citations: [{ path: 'src/session.ts', startLine: 2, endLine: 2, quote: 'x' }] })
  expect(r.isError).toBe(true)
  expect(r.text).toContain('Nothing was proposed')
  expect(r.text).toContain('src/session.ts line 2: quote_mismatch')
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

import { and, eq } from 'drizzle-orm'
import { afterEach, expect, test } from 'vitest'
import { accessGrants, apiTokens, checklistItems, codeHosts, proposals, repositories, scans, users } from '../server/db/schema'
import { setAgentDeps } from '../server/repos/agent-proposals'
import { createChecklist, listItems } from '../server/repos/checklists'
import { anonymous, signInAs, type Client } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedBasics, seedTeam } from './helpers/seed'

const db = useTestDb()
const COMMIT = 'c'.repeat(40)
// The fixture benchmark: V-222400 (SAML validity, high), V-222576 (session cookie, medium).
const SAML = 'V-222400', COOKIE = 'V-222576'
const FILE = 'const session = {\n  httpOnly: false,\n}\n'

afterEach(() => setAgentDeps({}))

async function setup() {
  const s = await seedBasics(db())
  const [host] = await db().insert(codeHosts).values({ kind: 'gitlab', name: 'GitLab', baseUrl: 'https://gitlab.example', authKind: 'token' }).returning()
  await db().update(repositories).set({ codeHostId: host!.id, externalId: '1', defaultBranch: 'main' }).where(eq(repositories.id, s.repositoryId))
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  const refs: string[] = []
  setAgentDeps({ host: async () => ({
    kind: 'gitlab',
    resolveRef: async (_r: unknown, ref: string) => { refs.push(ref); return COMMIT },
    readFile: async (_r: unknown, _sha: string, path: string) => (path === 'src/session.ts' ? FILE : null),
  }) as never })
  return { ...s, checklistId, refs }
}

async function tokenFor(person: Client, name = 'laptop', extra: Record<string, unknown> = {}): Promise<{ id: string; token: string }> {
  const made = await person.send('POST', '/api/tokens', { name, ...extra })
  expect(made.status).toBe(200)
  return made.body
}
const bearer = (token: string) => ({ authorization: `Bearer ${token}` })
const cookieOpen = { groupId: COOKIE, status: 'open', confidence: 'high', rationale: 'The cookie can be read by scripts.', findingDetails: 'httpOnly is false in src/session.ts.', citations: [{ path: 'src/session.ts', startLine: 2, endLine: 2, quote: 'httpOnly: false,' }] }

test('a token is shown once, kept only as a hash, and listed without its value', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const { token, id } = await tokenFor(person)
  expect(token).toMatch(/^astra_[A-Za-z0-9_-]{40,}$/)
  const [row] = await db().select().from(apiTokens)
  expect(JSON.stringify(row)).not.toContain(token)
  const list = await person.get('/api/tokens')
  expect(list.body).toEqual([expect.objectContaining({ id, name: 'laptop', hint: token.slice(-4), lastUsedAt: null })])
  expect(JSON.stringify(list.body)).not.toContain(token)
  expect(Date.parse(list.body[0].expiresAt)).toBeGreaterThan(Date.now() + 80 * 86_400_000)
})

test('a token authenticates requests with no cookie, and a revoked one answers 401', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const { token, id } = await tokenFor(person)
  expect((await anonymous.get(`/api/checklists/${s.checklistId}/summary`)).status).toBe(401)
  expect((await anonymous.get(`/api/checklists/${s.checklistId}/summary`, bearer(token))).status).toBe(200)
  expect((await anonymous.get(`/api/checklists/${s.checklistId}/summary`, bearer(`${token}x`))).status).toBe(401)
  expect((await db().select().from(apiTokens))[0]!.lastUsedAt).not.toBeNull()
  expect((await person.send('DELETE', `/api/tokens/${id}`)).status).toBe(200)
  expect((await anonymous.get(`/api/checklists/${s.checklistId}/summary`, bearer(token))).status).toBe(401)
})

test('a token stops working when it expires or its owner is deactivated', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const a = await tokenFor(person, 'a')
  const b = await tokenFor(person, 'b')
  await db().update(apiTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiTokens.id, a.id))
  expect((await anonymous.get('/api/tokens', bearer(a.token))).status).toBe(401)
  expect((await anonymous.get(`/api/checklists/${s.checklistId}/summary`, bearer(b.token))).status).toBe(200)
  await db().update(users).set({ active: false }).where(eq(users.id, person.userId))
  expect((await anonymous.get(`/api/checklists/${s.checklistId}/summary`, bearer(b.token))).status).toBe(401)
})

test('a token never exceeds its owner: it loses a team when the grant is removed', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'reviewer', [await seedTeam(db(), 'Other')]: 'reviewer' } })
  const { token } = await tokenFor(person)
  expect((await anonymous.get(`/api/checklists/${s.checklistId}/summary`, bearer(token))).status).toBe(200)
  await db().delete(accessGrants).where(and(eq(accessGrants.userId, person.userId), eq(accessGrants.teamId, s.teamId)))
  expect((await anonymous.get(`/api/checklists/${s.checklistId}/summary`, bearer(token))).status).toBe(404)
  expect((await anonymous.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: cookieOpen }, bearer(token))).status).toBe(404)
})

test('a token cannot make or revoke tokens, and an admin\'s token has no admin powers', async () => {
  await setup()
  const admin = await signInAs(db(), { admin: true })
  const { token, id } = await tokenFor(admin)
  expect((await anonymous.send('POST', '/api/tokens', { name: 'second' }, bearer(token))).status).toBe(403)
  expect((await anonymous.send('DELETE', `/api/tokens/${id}`, undefined, bearer(token))).status).toBe(403)
  expect((await anonymous.get('/api/admin/teams', bearer(token))).status).toBe(403)
  expect((await admin.get('/api/admin/teams')).status).toBe(200)
})

test('a person can revoke only their own tokens, and holds at most ten', async () => {
  const s = await setup()
  const one = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const two = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const { id } = await tokenFor(one)
  expect((await two.send('DELETE', `/api/tokens/${id}`)).status).toBe(404)
  expect((await two.get('/api/tokens')).body).toEqual([])
  for (let i = 0; i < 9; i++) await tokenFor(one, `t${i}`)
  expect((await one.send('POST', '/api/tokens', { name: 'eleventh' })).status).toBe(409)
  expect((await one.send('POST', '/api/tokens', { name: '' })).status).toBe(400)
})

test('a reviewer\'s token proposes a status with citations, and the item itself does not change', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const { token } = await tokenFor(person)
  const made = await anonymous.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: { ...cookieOpen, citations: [{ ...cookieOpen.citations[0], startLine: 3, endLine: 3 }] } }, bearer(token))
  expect(made.status).toBe(200)
  expect(made.body).toMatchObject({ outcome: 'proposed', proposalId: expect.any(String), commit: COMMIT })
  expect(s.refs).toEqual(['main'])

  const [proposal] = await db().select().from(proposals)
  expect(proposal).toMatchObject({ id: made.body.proposalId, status: 'open', state: 'pending', confidence: 'high' })
  const [scan] = await db().select().from(scans)
  expect(scan).toMatchObject({ trigger: 'agent', state: 'completed', commitSha: COMMIT, startedBy: person.userId, scope: { kind: 'rules', groupIds: [COOKIE] } })
  const item = (await listItems(db(), s.checklistId, {})).find((i) => i.groupId === COOKIE)!
  expect(item.status).toBe('not_reviewed')
  // The line number was one off; the stored citation points at the real line.
  const detail = await person.get(`/api/items/${item.id}`)
  expect(JSON.stringify(detail.body)).toContain('"startLine":2')
})

test('a token can propose but cannot decide: it may not accept its own proposal, set a status or start a scan', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'lead' } })
  const { token } = await tokenFor(person)
  const made = await anonymous.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: cookieOpen }, bearer(token))
  expect(made.status).toBe(200)
  const item = (await listItems(db(), s.checklistId, {})).find((i) => i.groupId === COOKIE)!

  const accept = await anonymous.send('POST', `/api/proposals/${made.body.proposalId}/accept`, {}, bearer(token))
  expect(accept.status).toBe(403)
  expect(accept.text).toMatch(/token/i)
  expect((await anonymous.send('PUT', `/api/items/${item.id}/decision`, { status: 'not_a_finding', findingDetails: 'Looks fine.', comments: '' }, bearer(token))).status).toBe(403)
  expect((await anonymous.send('POST', '/api/scans', { repositoryId: s.repositoryId, scope: { kind: 'full' } }, bearer(token))).status).toBe(403)
  expect((await anonymous.send('POST', '/api/repositories', { teamId: s.teamId, fullPath: 'acme/other' }, bearer(token))).status).toBe(403)

  expect((await listItems(db(), s.checklistId, {})).find((i) => i.groupId === COOKIE)!.status).toBe('not_reviewed')
  const [proposal] = await db().select().from(proposals)
  expect(proposal!.state).toBe('pending')
  // Reading still works, and the same person in the browser can do all of it.
  expect((await anonymous.get(`/api/items/${item.id}`, bearer(token))).status).toBe(200)
  expect((await person.send('POST', `/api/proposals/${made.body.proposalId}/accept`, {})).status).toBe(200)
})

test('a proposal on another ref reads that ref', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const made = await person.send('POST', '/api/proposals', { repositoryId: s.repositoryId, ref: 'feature/cookies', assessment: cookieOpen })
  expect(made.status).toBe(200)
  expect(s.refs).toEqual(['feature/cookies'])
})

test('a proposal whose citation does not hold is refused with the reason', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const { token } = await tokenFor(person)
  const wrongQuote = await anonymous.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: { ...cookieOpen, citations: [{ ...cookieOpen.citations[0], quote: 'httpOnly: true,' }] } }, bearer(token))
  expect(wrongQuote.status).toBe(422)
  expect(wrongQuote.body.data.citations).toEqual([{ path: 'src/session.ts', startLine: 2, reason: 'quote_mismatch' }])
  const noFile = await anonymous.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: { ...cookieOpen, citations: [{ ...cookieOpen.citations[0], path: 'src/missing.ts' }] } }, bearer(token))
  expect(noFile.body.data.citations[0].reason).toBe('file_not_found')
  const none = await anonymous.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: { ...cookieOpen, citations: [] } }, bearer(token))
  expect(none.status).toBe(422)
  expect(await db().select().from(proposals)).toEqual([])
  expect(await db().select().from(scans)).toEqual([])
})

test('a viewer\'s token cannot propose, and an unknown rule is refused', async () => {
  const s = await setup()
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  expect((await anonymous.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: cookieOpen }, bearer((await tokenFor(viewer)).token))).status).toBe(403)
  expect((await reviewer.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: { ...cookieOpen, groupId: 'V-999999' } })).status).toBe(404)
  expect((await reviewer.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: { ...cookieOpen, status: 'undetermined' } })).status).toBe(400)
})

test('an agent\'s Not a finding on a CAT I rule is not proposed; the item is flagged for a person', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const made = await person.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: { ...cookieOpen, groupId: SAML, status: 'not_a_finding', findingDetails: '' } })
  expect(made.status).toBe(200)
  expect(made.body).toMatchObject({ outcome: 'needs_a_person', proposalId: null })
  expect(await db().select().from(proposals)).toEqual([])
  const [item] = await db().select().from(checklistItems).where(and(eq(checklistItems.checklistId, s.checklistId), eq(checklistItems.groupId, SAML)))
  expect(item).toMatchObject({ status: 'not_reviewed', needsDecision: true })
})

test('an agent proposal does not become the commit that changed-files scans compare with', async () => {
  const s = await setup()
  const person = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  await person.send('POST', '/api/proposals', { repositoryId: s.repositoryId, assessment: cookieOpen })
  const { lastCompletedCommit } = await import('../server/repos/scans')
  const [scan] = await db().select().from(scans)
  expect(await lastCompletedCommit(db(), { ...scan!, id: '00000000-0000-7000-8000-000000000000' })).toBeNull()
})

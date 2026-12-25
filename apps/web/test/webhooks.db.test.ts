import { createHmac } from 'node:crypto'
import path from 'node:path'
import { loadPack, seal, type ScanResult } from '@astra/ai'
import type { Assessment } from '@astra/core'
import { MockLanguageModelV4 } from 'ai/test'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { checklistItems, codeHosts, fixes, proposals, repositories, scans, teams } from '../server/db/schema'
import { runScanJob } from '../server/jobs/scan'
import { createChecklist, decideItem, listItems } from '../server/repos/checklists'
import { lastCompletedCommit, setScanDeps, type ScanDeps } from '../server/repos/scans'
import { checkBranches, setTriggerDeps, webhookDetails, weeklyScans } from '../server/repos/triggers'
import { appSecret } from '../server/utils/config'
import { anonymous } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedBasics, seedRepo } from './helpers/seed'

const db = useTestDb()
const SHA = 'c'.repeat(40), HEAD = 'e'.repeat(40)
const SAML = 'V-222400', COOKIE = 'V-222576'
let pack: Awaited<ReturnType<typeof loadPack>>
beforeAll(async () => { pack = await loadPack(path.join(import.meta.dirname, '../../../packs/asd')) })

let queued: string[] = []
let comments: { number: number; marker: string; body: string }[] = []
let heads: Record<string, string> = {}
const model = () => ({ model: new MockLanguageModelV4({}), label: 'Lab, small' })
const assessment = (groupId: string, status: Assessment['status']): Assessment => ({ groupId, status, confidence: 'high', rationale: 'r', findingDetails: 'The cookie is readable by scripts.', citations: [] })
function scanDepsFor(over: Partial<ScanDeps> = {}): ScanDeps {
  return {
    enqueue: async (id) => { queued.push(id) }, pack: async () => pack, models: async () => ({ profile: model(), assess: model(), verify: model() }),
    snapshot: async (_db, scan) => ({ commit: scan.ref, workspace: { dispose: async () => {} } as never, changedPaths: ['src/server.ts'] }),
    runScan: async () => ({ state: 'completed', profileFacts: {} as ScanResult['profileFacts'], profileNotes: '', assessments: [assessment(COOKIE, 'open'), assessment(SAML, 'open')], undetermined: [], reasons: {}, verify: {}, modelFailures: [], tokens: 10 }),
    ...over,
  }
}
afterEach(() => { setScanDeps({}); setTriggerDeps({}); queued = []; comments = []; heads = {} })

async function setup(kind: 'github' | 'gitlab' = 'github', flags: Partial<typeof repositories.$inferInsert> = { scanOnPush: true, scanOnPr: true }) {
  const s = await seedBasics(db())
  const [host] = await db().insert(codeHosts).values({ kind, name: kind, baseUrl: `https://${kind}.example`, authKind: 'token', credentialsCiphertext: seal(JSON.stringify({ token: 't' }), appSecret()) }).returning()
  await db().update(repositories).set({ codeHostId: host!.id, externalId: '7', defaultBranch: 'main', ...flags }).where(eq(repositories.id, s.repositoryId))
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  setScanDeps(scanDepsFor())
  setTriggerDeps({ host: async () => ({ resolveRef: async (r: { externalId: string }) => heads[r.externalId] ?? SHA, upsertComment: async (_r: unknown, number: number, marker: string, body: string) => { comments.push({ number, marker, body }) } }) as never })
  const { secret } = await webhookDetails(db(), host!.id)
  return { ...s, hostId: host!.id, checklistId, secret, reviewer: { userId: s.userId, role: 'reviewer' as const } }
}
const githubDelivery = (hostId: string, secret: string, event: string, payload: unknown) => {
  const body = JSON.stringify(payload)
  return anonymous.send('POST', `/webhooks/host/${hostId}`, payload, { 'x-github-event': event, 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` })
}
const push = (sha = SHA, ref = 'refs/heads/main') => ({ ref, after: sha, repository: { id: 7 } })
const pull = (action: string, number = 12, merged = false) => ({ action, number, pull_request: { merged, head: { sha: HEAD } }, repository: { id: 7 } })
const scansOf = (repositoryId: string) => db().select().from(scans).where(eq(scans.repositoryId, repositoryId))

test('a delivery with a forged signature, or for a connection that does not exist, is refused with 401 and does nothing', async () => {
  const s = await setup()
  expect((await githubDelivery(s.hostId, 'a-guess', 'push', push())).status).toBe(401)
  expect((await githubDelivery('01a2b000-0000-7000-8000-00000000ffff', s.secret, 'push', push())).status).toBe(401)
  expect((await githubDelivery('not-an-id', s.secret, 'push', push())).status).toBe(401)
  expect(await scansOf(s.repositoryId)).toEqual([])
  expect((await db().select().from(codeHosts))[0]!.webhookMode).toBe('scheduled_check')
})

test('a push to the default branch queues a scan of what changed, once, and marks the connection as receiving webhooks', async () => {
  const s = await setup()
  expect((await githubDelivery(s.hostId, s.secret, 'push', push())).status).toBe(200)
  expect(await scansOf(s.repositoryId)).toMatchObject([{ trigger: 'push', ref: SHA, scope: { kind: 'changed' }, state: 'queued', startedBy: null }])
  expect(queued).toHaveLength(1)
  expect((await db().select().from(codeHosts))[0]!.webhookMode).toBe('webhook')
  // The host sends a delivery again when it did not hear back in time.
  await githubDelivery(s.hostId, s.secret, 'push', push())
  expect(await scansOf(s.repositoryId)).toHaveLength(1)
})

test('a push queues nothing when the repository does not scan on push, or when it is to another branch', async () => {
  const s = await setup('github', { scanOnPush: false, scanOnPr: false })
  expect((await githubDelivery(s.hostId, s.secret, 'push', push())).status).toBe(200)
  await db().update(repositories).set({ scanOnPush: true })
  expect((await githubDelivery(s.hostId, s.secret, 'push', push('d'.repeat(40), 'refs/heads/feature'))).status).toBe(200)
  expect(await scansOf(s.repositoryId)).toEqual([])
})

test('a second push before the first scan has started moves that scan to the newer commit', async () => {
  const s = await setup()
  await githubDelivery(s.hostId, s.secret, 'push', push())
  await githubDelivery(s.hostId, s.secret, 'push', push('d'.repeat(40)))
  expect(await scansOf(s.repositoryId)).toMatchObject([{ ref: 'd'.repeat(40), state: 'queued' }])
})

test('a delivery is accepted even when no scan can be started', async () => {
  const s = await setup()
  await db().update(teams).set({ monthlyTokenLimit: 1 })
  await db().insert(scans).values({ repositoryId: s.repositoryId, checklistId: s.checklistId, ref: 'main', tokenBudget: 1, tokensUsed: 5, state: 'completed' })
  expect((await githubDelivery(s.hostId, s.secret, 'push', push())).status).toBe(200)
  expect(await scansOf(s.repositoryId)).toHaveLength(1)
})

test('an opened or updated pull request queues a scan of its head commit when the repository asks for it', async () => {
  const s = await setup()
  expect((await githubDelivery(s.hostId, s.secret, 'pull_request', pull('opened'))).status).toBe(200)
  expect(await scansOf(s.repositoryId)).toMatchObject([{ trigger: 'pull_request', ref: HEAD, scope: { kind: 'changed' }, changeRequestNumber: 12 }])
  await db().update(repositories).set({ scanOnPr: false })
  await githubDelivery(s.hostId, s.secret, 'pull_request', pull('synchronize', 13))
  expect(await scansOf(s.repositoryId)).toHaveLength(1)
})

test('a pull request scan changes nothing in the checklist and leaves one comment naming the rules that would become Open', async () => {
  const s = await setup()
  const items = await listItems(db(), s.checklistId, {})
  await decideItem(db(), items.find((i) => i.groupId === SAML)!.id, s.reviewer, { status: 'open', findingDetails: 'Already known.', comments: '' })
  await githubDelivery(s.hostId, s.secret, 'pull_request', pull('opened'))
  const [scan] = await scansOf(s.repositoryId)
  await runScanJob(db(), scan!.id)

  expect((await scansOf(s.repositoryId))[0]).toMatchObject({ state: 'completed', commitSha: HEAD })
  expect(await db().select().from(proposals)).toEqual([])
  expect((await db().select().from(checklistItems).where(and(eq(checklistItems.checklistId, s.checklistId), eq(checklistItems.groupId, COOKIE))))[0]!.status).toBe('not_reviewed')
  expect(comments).toHaveLength(1)
  expect(comments[0]).toMatchObject({ number: 12, marker: 'astra-scan' })
  expect(comments[0]!.body).toContain('1 rule would become Open')
  expect(comments[0]!.body).toContain(COOKIE)
  expect(comments[0]!.body).not.toContain(SAML) // already Open: not news
  // A later "what changed" scan of the branch must not start from a pull request's commit.
  expect(await lastCompletedCommit(db(), { ...scan!, id: '01a2b000-0000-7000-8000-00000000aaaa' })).toBeNull()

  setScanDeps(scanDepsFor({ runScan: async () => ({ state: 'completed', profileFacts: {} as ScanResult['profileFacts'], profileNotes: '', assessments: [assessment(COOKIE, 'not_a_finding')], undetermined: [], reasons: {}, verify: {}, modelFailures: [], tokens: 10 }) }))
  await githubDelivery(s.hostId, s.secret, 'pull_request', pull('synchronize'))
  await runScanJob(db(), (await scansOf(s.repositoryId)).find((x) => x.state === 'queued')!.id)
  expect(comments[1]!.body).toContain('No rule would become Open')
})

test('a merged or closed pull request that is one of ASTRA\'s fixes updates the fix, and is not scanned', async () => {
  const s = await setup()
  const fix = (prNumber: number) => db().insert(fixes).values({ repositoryId: s.repositoryId, groupIds: [COOKIE], title: 't', baseSha: SHA, state: 'pr_open', prNumber }).returning()
  const [a] = await fix(12)
  const [b] = await fix(13)
  await githubDelivery(s.hostId, s.secret, 'pull_request', pull('synchronize', 12))
  expect(await scansOf(s.repositoryId)).toEqual([])
  await githubDelivery(s.hostId, s.secret, 'pull_request', pull('closed', 12, true))
  await githubDelivery(s.hostId, s.secret, 'pull_request', pull('closed', 13))
  expect((await db().select().from(fixes).where(eq(fixes.id, a!.id)))[0]!.state).toBe('merged')
  expect((await db().select().from(fixes).where(eq(fixes.id, b!.id)))[0]!.state).toBe('closed')
})

test('a GitLab delivery is checked by its secret token', async () => {
  const s = await setup('gitlab')
  const payload = { object_kind: 'push', ref: 'refs/heads/main', after: SHA, project: { id: 7 } }
  expect((await anonymous.send('POST', `/webhooks/host/${s.hostId}`, payload, { 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': 'wrong' })).status).toBe(401)
  expect((await anonymous.send('POST', `/webhooks/host/${s.hostId}`, payload, { 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': s.secret })).status).toBe(200)
  expect(await scansOf(s.repositoryId)).toMatchObject([{ trigger: 'push', ref: SHA }])
})

test('a GitHub App delivery finds its connection by the signature', async () => {
  const s = await setup()
  await db().update(codeHosts).set({ authKind: 'app', credentialsCiphertext: seal(JSON.stringify({ appId: '1', privateKey: 'k', webhookSecret: 'app-secret' }), appSecret()) })
  expect((await githubDelivery('github-app', 'not-it', 'push', push())).status).toBe(401)
  expect((await githubDelivery('github-app', 'app-secret', 'push', push())).status).toBe(200)
  expect(await scansOf(s.repositoryId)).toHaveLength(1)
})

test('where webhooks do not arrive, or have stopped arriving, the scheduled check treats a new head of the default branch like a push', async () => {
  const s = await setup()
  heads['7'] = SHA
  expect(await checkBranches(db())).toBe(1)
  expect(await scansOf(s.repositoryId)).toMatchObject([{ trigger: 'push', ref: SHA }])
  expect(await checkBranches(db())).toBe(0) // the same head: nothing new
  // A connection that has received webhooks is asked too: they may have stopped.
  await db().update(codeHosts).set({ webhookMode: 'webhook' })
  await db().update(scans).set({ state: 'completed' })
  heads['7'] = HEAD
  expect(await checkBranches(db())).toBe(1)
})

test('the scheduled check carries on past a repository the host refuses', async () => {
  const s = await setup()
  const other = await seedRepo(db(), s.teamId, 'acme/gone')
  await db().update(repositories).set({ codeHostId: s.hostId, externalId: '8', scanOnPush: true }).where(eq(repositories.id, other))
  await createChecklist(db(), other, s.versionId)
  setTriggerDeps({ host: async () => ({ resolveRef: async (r: { externalId: string }) => { if (r.externalId === '8') throw new Error('404'); return SHA } }) as never })
  expect(await checkBranches(db())).toBe(1)
})

test('the weekly job queues a full scan for the repositories that ask for one', async () => {
  const s = await setup('github', { weeklyScan: true })
  const other = await seedRepo(db(), s.teamId, 'acme/quiet')
  await db().update(repositories).set({ codeHostId: s.hostId, externalId: '8' }).where(eq(repositories.id, other))
  await createChecklist(db(), other, s.versionId)
  expect(await weeklyScans(db())).toBe(1)
  expect(await scansOf(s.repositoryId)).toMatchObject([{ trigger: 'weekly', scope: { kind: 'full' }, ref: 'main' }])
  expect(await scansOf(other)).toEqual([])
})

test('only an admin is shown a connection\'s webhook address and secret, and a GitLab signing token saved there is then required', async () => {
  const s = await setup('gitlab')
  const { signInAs } = await import('./helpers/app')
  const lead = await signInAs(db(), { teams: { [s.teamId]: 'lead' } })
  expect((await lead.get(`/api/admin/code-hosts/${s.hostId}/webhook`)).status).toBe(403)
  const admin = await signInAs(db(), { admin: true })
  const shown = await admin.get(`/api/admin/code-hosts/${s.hostId}/webhook`)
  expect(shown.body).toMatchObject({ secret: s.secret, hasSigningToken: false, managedByApp: false })
  expect(shown.body.url).toMatch(new RegExp(`/webhooks/host/${s.hostId}$`))
  expect(shown.headers.get('cache-control')).toBe('no-store')

  const key = Buffer.from('a signing key of some length').toString('base64')
  expect((await admin.send('PUT', `/api/admin/code-hosts/${s.hostId}/webhook`, { signingToken: `whsec_${key}` })).body).toMatchObject({ hasSigningToken: true, secret: s.secret })
  const payload = { object_kind: 'push', ref: 'refs/heads/main', after: SHA, project: { id: 7 } }
  expect((await anonymous.send('POST', `/webhooks/host/${s.hostId}`, payload, { 'x-gitlab-event': 'Push Hook', 'x-gitlab-token': s.secret })).status).toBe(401)
  const ts = String(Math.floor(Date.now() / 1000))
  const sig = createHmac('sha256', Buffer.from(key, 'base64')).update(`m1.${ts}.${JSON.stringify(payload)}`).digest('base64')
  expect((await anonymous.send('POST', `/webhooks/host/${s.hostId}`, payload, { 'x-gitlab-event': 'Push Hook', 'webhook-id': 'm1', 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` })).status).toBe(200)
  expect((await admin.send('PUT', `/api/admin/code-hosts/${s.hostId}/webhook`, { signingToken: '' })).body).toMatchObject({ hasSigningToken: false })
})

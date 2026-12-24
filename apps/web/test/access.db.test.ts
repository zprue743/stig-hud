import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, expect, test, vi } from 'vitest'
import { accessGrants, auditLog, groupMappings, teams } from '../server/db/schema'
import { AccessFileError, applyAccessFile } from '../server/utils/access-file'
import { signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedRepo, seedTeam, seedUser } from './helpers/seed'

const db = useTestDb()
afterEach(() => { vi.unstubAllEnvs() })

async function twoTeams() {
  const a = await seedTeam(db(), 'Alpha')
  const b = await seedTeam(db(), 'Bravo')
  const repoA = await seedRepo(db(), a, 'acme/alpha-app')
  const repoB = await seedRepo(db(), b, 'acme/bravo-app')
  return { a, b, repoA, repoB }
}

test('people see only the repositories of their own teams, and another team\'s answers 404', async () => {
  const t = await twoTeams()
  const reviewer = await signInAs(db(), { teams: { [t.a]: 'reviewer' } })
  const list = await reviewer.get('/api/repositories')
  expect(list.body.map((r: { fullPath: string }) => r.fullPath)).toEqual(['acme/alpha-app'])
  expect((await reviewer.get(`/api/repositories/${t.repoA}`)).status).toBe(200)
  expect((await reviewer.get(`/api/repositories/${t.repoB}`)).status).toBe(404)
  expect((await reviewer.get('/api/repositories/018f0000-0000-7000-8000-000000000000')).status).toBe(404)
  const reader = await signInAs(db(), { teams: { [t.a]: 'report_reader' } })
  expect((await reader.get('/api/repositories')).body).toHaveLength(1)
  const everyone = await signInAs(db(), { allTeams: 'viewer' })
  expect((await everyone.get('/api/repositories')).body).toHaveLength(2)
})

test('removing a grant takes effect on the same session\'s next request', async () => {
  const t = await twoTeams()
  const reviewer = await signInAs(db(), { teams: { [t.a]: 'reviewer' } })
  expect((await reviewer.get(`/api/repositories/${t.repoA}`)).status).toBe(200)
  await db().delete(accessGrants).where(eq(accessGrants.userId, reviewer.userId))
  expect((await reviewer.get(`/api/repositories/${t.repoA}`)).status).toBe(404)
})

test('a lead manages their own team and cannot see another', async () => {
  const t = await twoTeams()
  const lead = await signInAs(db(), { teams: { [t.a]: 'lead' } })
  const existing = await seedUser(db(), 'dana')
  const add = await lead.send('POST', `/api/teams/${t.a}/members`, { login: 'dana', role: 'reviewer' })
  expect(add.status).toBe(200)
  expect(add.body).toMatchObject({ kind: 'grant' })
  const invite = await lead.send('POST', `/api/teams/${t.a}/members`, { login: 'not-yet-here', role: 'viewer' })
  expect(invite.body).toMatchObject({ kind: 'invitation' })
  const page = await lead.get(`/api/teams/${t.a}`)
  expect(page.status).toBe(200)
  expect(page.body.members.map((m: { login: string; role: string }) => [m.login, m.role]).sort()).toContainEqual(['dana', 'reviewer'])
  expect(page.body.invitations.map((i: { login: string }) => i.login)).toEqual(['not-yet-here'])
  expect(page.body.repositories.map((r: { fullPath: string }) => r.fullPath)).toEqual(['acme/alpha-app'])

  expect((await lead.send('POST', `/api/teams/${t.b}/members`, { login: 'dana', role: 'reviewer' })).status).toBe(404)
  expect((await lead.get(`/api/teams/${t.b}`)).status).toBe(404)
  const reviewer = await signInAs(db(), { teams: { [t.a]: 'reviewer' } })
  expect((await reviewer.send('POST', `/api/teams/${t.a}/members`, { login: 'dana', role: 'lead' })).status).toBe(403)

  const grantId = add.body.id
  expect((await lead.send('DELETE', `/api/teams/${t.a}/members/${grantId}`)).status).toBe(200)
  expect(await db().select().from(accessGrants).where(eq(accessGrants.userId, existing))).toHaveLength(0)
})

test('every admin route answers 403 for a team lead', async () => {
  const t = await twoTeams()
  const lead = await signInAs(db(), { teams: { [t.a]: 'lead' } })
  for (const url of ['/api/admin/teams', '/api/admin/people', '/api/admin/mappings', '/api/admin/repositories', `/api/admin/effective-access?repository=${t.repoA}`, '/api/audit', '/api/settings']) {
    expect([url, (await lead.get(url)).status]).toEqual([url, 403])
  }
  expect((await lead.send('POST', '/api/admin/teams', { name: 'Mine' })).status).toBe(403)
  expect((await lead.send('POST', `/api/admin/repositories/${t.repoA}/move`, { teamId: t.b })).status).toBe(403)
})

test('an admin creates, renames and archives teams, and an archived team is hidden', async () => {
  const admin = await signInAs(db(), { admin: true })
  const made = await admin.send('POST', '/api/admin/teams', { name: 'Payments' })
  expect(made.status).toBe(200)
  expect((await admin.send('POST', '/api/admin/teams', { name: 'payments' })).status).toBe(409)
  const id = made.body.id
  expect((await admin.send('PATCH', `/api/admin/teams/${id}`, { name: 'Payments platform' })).body.name).toBe('Payments platform')
  const repo = await seedRepo(db(), id, 'acme/pay')
  const viewer = await signInAs(db(), { teams: { [id]: 'viewer' } })
  expect((await viewer.get(`/api/repositories/${repo}`)).status).toBe(200)
  await admin.send('PATCH', `/api/admin/teams/${id}`, { archived: true })
  expect((await viewer.get(`/api/repositories/${repo}`)).status).toBe(404)
  expect((await admin.get('/api/repositories')).body).toHaveLength(0)
  expect((await admin.get('/api/admin/teams')).body.find((x: { id: string }) => x.id === id).archivedAt).toBeTruthy()
})

test('the last admin cannot be demoted or deactivated, and deactivating a person ends their session', async () => {
  const admin = await signInAs(db(), { admin: true })
  expect((await admin.send('PATCH', `/api/admin/people/${admin.userId}`, { isAdmin: false })).status).toBe(409)
  expect((await admin.send('PATCH', `/api/admin/people/${admin.userId}`, { active: false })).status).toBe(409)
  const second = await signInAs(db(), { admin: true })
  expect((await admin.send('PATCH', `/api/admin/people/${second.userId}`, { active: false })).status).toBe(200)
  expect((await second.get('/api/library')).status).toBe(401)
  expect((await admin.send('PATCH', `/api/admin/people/${admin.userId}`, { isAdmin: false })).status).toBe(409)
})

test('an admin grants and removes access, including for all teams', async () => {
  const t = await twoTeams()
  const admin = await signInAs(db(), { admin: true })
  const person = await signInAs(db(), { teams: { [t.a]: 'viewer' } })
  const g = await admin.send('POST', '/api/admin/grants', { userId: person.userId, teamId: null, role: 'report_reader' })
  expect(g.status).toBe(200)
  expect((await person.get('/api/repositories')).body).toHaveLength(2)
  const people = await admin.get('/api/admin/people')
  const row = people.body.find((p: { id: string }) => p.id === person.userId)
  expect(row.grants).toHaveLength(2)
  expect((await admin.send('DELETE', `/api/admin/grants/${g.body.id}`)).status).toBe(200)
  expect((await person.get('/api/repositories')).body).toHaveLength(1)
})

test('moving a repository is for admins and is written to the audit log with both teams', async () => {
  const t = await twoTeams()
  const admin = await signInAs(db(), { admin: true })
  const r = await admin.send('POST', `/api/admin/repositories/${t.repoA}/move`, { teamId: t.b })
  expect(r.status).toBe(200)
  const [log] = await db().select().from(auditLog).where(eq(auditLog.action, 'repository.moved'))
  expect(log).toMatchObject({ actor: admin.userId, teamId: t.b, detail: { fromTeamId: t.a, toTeamId: t.b } })
  const reviewerA = await signInAs(db(), { teams: { [t.a]: 'reviewer' } })
  expect((await reviewerA.get(`/api/repositories/${t.repoA}`)).status).toBe(404)
})

test('a lead can add a repository to their own team, and only an admin can remove one from another', async () => {
  const t = await twoTeams()
  const lead = await signInAs(db(), { teams: { [t.a]: 'lead' } })
  const made = await lead.send('POST', '/api/repositories', { teamId: t.a, fullPath: 'acme/new-thing' })
  expect(made.status).toBe(200)
  expect((await lead.send('POST', '/api/repositories', { teamId: t.b, fullPath: 'acme/other' })).status).toBe(404)
  expect((await lead.send('POST', '/api/repositories', { teamId: t.a, fullPath: 'acme/new-thing' })).status).toBe(409)
  const reviewer = await signInAs(db(), { teams: { [t.a]: 'reviewer' } })
  expect((await reviewer.send('POST', '/api/repositories', { teamId: t.a, fullPath: 'acme/x' })).status).toBe(403)
  expect((await lead.send('DELETE', `/api/repositories/${t.repoB}`)).status).toBe(404)
  expect((await lead.send('DELETE', `/api/repositories/${made.body.id}`)).status).toBe(200)
})

test('"who can see what" explains each person\'s access by the grant or group behind it', async () => {
  const t = await twoTeams()
  const admin = await signInAs(db(), { admin: true })
  const reviewer = await signInAs(db(), { teams: { [t.a]: 'reviewer' }, login: 'rev' })
  const leader = await signInAs(db(), { allTeams: 'report_reader', login: 'boss' })
  const byUser = await admin.get(`/api/admin/effective-access?user=${reviewer.userId}`)
  expect(byUser.body.teams).toEqual([{ teamId: t.a, teamName: 'Alpha', role: 'reviewer', reasons: ['Granted reviewer in Alpha'], repositories: ['acme/alpha-app'] }])
  const byRepo = await admin.get(`/api/admin/effective-access?repository=${t.repoB}`)
  const logins = byRepo.body.people.map((p: { login: string }) => p.login)
  expect(logins).toContain('boss')
  expect(logins).not.toContain('rev')
  expect(byRepo.body.people.find((p: { id: string }) => p.id === leader.userId).reasons).toEqual(['Granted report reader in all teams'])
  expect(byRepo.body.people.find((p: { id: string }) => p.id === admin.userId).reasons).toEqual(['Admin'])
  const csv = await admin.get(`/api/admin/effective-access?repository=${t.repoB}&format=csv`)
  expect(csv.headers.get('content-type')).toMatch(/text\/csv/)
  expect(csv.text.split('\n')[0]).toBe('login,name,role,reason')
})

test('group mappings are managed by admins', async () => {
  const t = await twoTeams()
  const admin = await signInAs(db(), { admin: true })
  const m = await admin.send('POST', '/api/admin/mappings', { groupPath: '/ASTRA/Alpha/Devs', teamId: t.a, role: 'reviewer' })
  expect(m.status).toBe(200)
  expect((await admin.send('POST', '/api/admin/mappings', { groupPath: '/ASTRA/Admins', teamId: null, role: 'admin' })).status).toBe(200)
  expect((await admin.get('/api/admin/mappings')).body).toHaveLength(2)
  expect((await admin.send('DELETE', `/api/admin/mappings/${m.body.id}`)).status).toBe(200)
})

function accessFile(text: string): string {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'astra-access-')), 'access.yaml')
  writeFileSync(f, text)
  return f
}
const FILE = `admins:
  groups: ["/ASTRA/Admins"]
teams:
  - name: Payments
    groups:
      - { group: "/ASTRA/Payments/Leads", role: lead }
      - { group: "/ASTRA/Payments/Developers", role: reviewer }
allTeams:
  - { group: "/ASTRA/Leadership", role: report_reader }
`
const mappings = () => db().select().from(groupMappings).orderBy(groupMappings.groupPath)

test('the access file creates its teams and mappings, and applying it twice changes nothing', async () => {
  const f = accessFile(FILE)
  const first = await applyAccessFile(db(), f)
  expect(first).toEqual({ teamsCreated: 1, mappingsAdded: 4, mappingsRemoved: 0, hasAdminGroup: true })
  const rows = await mappings()
  expect(rows.map((m) => [m.groupPath, m.role, m.managedByFile])).toEqual([
    ['/ASTRA/Admins', 'admin', true], ['/ASTRA/Leadership', 'report_reader', true],
    ['/ASTRA/Payments/Developers', 'reviewer', true], ['/ASTRA/Payments/Leads', 'lead', true],
  ])
  const [team] = await db().select().from(teams)
  expect(team).toMatchObject({ name: 'Payments', managedByFile: true })
  expect(rows.find((m) => m.role === 'lead')!.teamId).toBe(team!.id)
  expect(await applyAccessFile(db(), f)).toEqual({ teamsCreated: 0, mappingsAdded: 0, mappingsRemoved: 0, hasAdminGroup: true })
  expect((await mappings()).map((m) => m.id)).toEqual(rows.map((m) => m.id))
})

test('removing an entry from the file removes that mapping, and mappings made by hand are left alone', async () => {
  await applyAccessFile(db(), accessFile(FILE))
  const admin = await signInAs(db(), { admin: true })
  await admin.send('POST', '/api/admin/mappings', { groupPath: '/By/Hand', teamId: null, role: 'viewer' })
  const r = await applyAccessFile(db(), accessFile(FILE.replace('      - { group: "/ASTRA/Payments/Developers", role: reviewer }\n', '')))
  expect(r).toMatchObject({ mappingsAdded: 0, mappingsRemoved: 1 })
  expect((await mappings()).map((m) => m.groupPath)).toEqual(['/ASTRA/Admins', '/ASTRA/Leadership', '/ASTRA/Payments/Leads', '/By/Hand'])
})

test('rows that came from the file cannot be edited through the API', async () => {
  await applyAccessFile(db(), accessFile(FILE))
  const admin = await signInAs(db(), { admin: true })
  const [m] = await mappings()
  expect((await admin.send('DELETE', `/api/admin/mappings/${m!.id}`)).status).toBe(409)
  const [team] = await db().select().from(teams)
  expect((await admin.send('PATCH', `/api/admin/teams/${team!.id}`, { name: 'Renamed' })).status).toBe(409)
})

test('a malformed access file stops with the line number', async () => {
  await expect(applyAccessFile(db(), accessFile(FILE.replace('role: lead', 'role: boss')))).rejects.toThrow(/line 6 /)
  await expect(applyAccessFile(db(), accessFile('teams: [unclosed'))).rejects.toBeInstanceOf(AccessFileError)
  await expect(applyAccessFile(db(), '/nonexistent/access.yaml')).rejects.toThrow(/could not be read/)
})

test('the team list counts each team\'s own repositories', async () => {
  const t = await twoTeams()
  await seedRepo(db(), t.a, 'acme/alpha-api')
  await seedTeam(db(), 'Charlie')
  const admin = await signInAs(db(), { admin: true })
  const list = (await admin.get('/api/admin/teams')).body as { name: string; repositoryCount: number }[]
  expect(Object.fromEntries(list.map((x) => [x.name, x.repositoryCount]))).toEqual({ Alpha: 2, Bravo: 1, Charlie: 0 })
})

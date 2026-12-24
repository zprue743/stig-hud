import { eq } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { reportShares } from '../server/db/schema'
import { createChecklist, decideItem, listItems } from '../server/repos/checklists'
import { anonymous, signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedBasics, seedMiniBenchmark, seedRepo, seedTeam } from './helpers/seed'

const db = useTestDb()
const COOKIE = 'V-222576'

async function setup() {
  const s = await seedBasics(db())
  const checklistId = await createChecklist(db(), s.repositoryId, s.versionId)
  const item = (await listItems(db(), checklistId, {})).find((i) => i.groupId === COOKIE)!
  return { ...s, checklistId, item, reviewer: { userId: s.userId, role: 'reviewer' as const } }
}

test('a share link freezes the report: it reads the same after the live numbers change', async () => {
  const s = await setup()
  const reader = await signInAs(db(), { teams: { [s.teamId]: 'report_reader' }, login: 'r.alvarez' })
  const made = await reader.send('POST', '/api/reports/share', { repositoryId: s.repositoryId })
  expect(made.status).toBe(200)
  expect(made.body.path).toMatch(/^\/reporting\/shared\/[A-Za-z0-9_-]{30,}$/)
  const token = (made.body.path as string).split('/').at(-1)!

  await decideItem(db(), s.item.id, s.reviewer, { status: 'open', findingDetails: 'httpOnly is false.', comments: '' })
  const live = await reader.get(`/api/reports?repositoryId=${s.repositoryId}`)
  expect(live.body.report.current.needsWork).toBe(1)

  const shared = await reader.get(`/api/reports/shared/${token}`)
  expect(shared.status).toBe(200)
  expect(shared.body.report.current.needsWork).toBe(0)
  expect(shared.body.headline.standing).toEqual(expect.any(String))
  expect(shared.body).toMatchObject({ createdByName: 'r.alvarez', scope: expect.stringContaining('acme/') })
  expect(Date.parse(shared.body.createdAt)).not.toBeNaN()
})

test('the token is not kept as it is handed out', async () => {
  const s = await setup()
  const reader = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const token = ((await reader.send('POST', '/api/reports/share', { repositoryId: s.repositoryId })).body.path as string).split('/').at(-1)!
  const [row] = await db().select().from(reportShares)
  expect(row!.tokenHash).not.toContain(token)
  expect(JSON.stringify(row)).not.toContain(token)
})

test('a share link needs sign-in and opens only for people who can see every team it covers', async () => {
  const s = await setup()
  const otherTeam = await seedTeam(db(), 'Other')
  const otherRepo = await seedRepo(db(), otherTeam)
  await createChecklist(db(), otherRepo, await seedMiniBenchmark(db()).catch(() => s.versionId))
  const both = await signInAs(db(), { teams: { [s.teamId]: 'report_reader', [otherTeam]: 'report_reader' } })
  const one = await signInAs(db(), { teams: { [s.teamId]: 'lead' } })
  const outsider = await signInAs(db(), { teams: { [otherTeam]: 'lead' } })

  const single = ((await one.send('POST', '/api/reports/share', { repositoryId: s.repositoryId })).body.path as string).split('/').at(-1)!
  expect((await anonymous.get(`/api/reports/shared/${single}`)).status).toBe(401)
  expect((await both.get(`/api/reports/shared/${single}`)).status).toBe(200)
  // An admin sees teams with no repositories too; the scope names only the teams in the report.
  const admin = await signInAs(db(), { admin: true })
  await seedTeam(db(), 'Empty')
  const byTeam = ((await admin.send('POST', '/api/reports/share', { teamId: s.teamId })).body.path as string).split('/').at(-1)!
  expect((await admin.get(`/api/reports/shared/${byTeam}`)).body.scope).toMatch(/^All repositories of (?!\d)/)
  expect((await outsider.get(`/api/reports/shared/${single}`)).status).toBe(404)
  expect((await one.get('/api/reports/shared/not-a-real-token-not-a-real-token-xx')).status).toBe(404)

  // A report of everything its maker could see covers both teams, so seeing one of them is not enough.
  const wide = ((await both.send('POST', '/api/reports/share', {})).body.path as string).split('/').at(-1)!
  expect((await both.get(`/api/reports/shared/${wide}`)).body.scope).toBe('All repositories of 2 teams')
  expect((await one.get(`/api/reports/shared/${wide}`)).status).toBe(404)
  // An admin sees every team.
  expect((await (await signInAs(db(), { admin: true })).get(`/api/reports/shared/${wide}`)).status).toBe(200)
})

test('a person cannot share a report of a repository or team they cannot see', async () => {
  const s = await setup()
  const outsider = await signInAs(db(), { teams: { [await seedTeam(db(), 'Other')]: 'lead' } })
  expect((await outsider.send('POST', '/api/reports/share', { repositoryId: s.repositoryId })).status).toBe(404)
  expect((await outsider.send('POST', '/api/reports/share', { teamId: s.teamId })).status).toBe(404)
  expect(await db().select().from(reportShares)).toEqual([])
})

test('a share link stops working when it is older than a year', async () => {
  const s = await setup()
  const reader = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const token = ((await reader.send('POST', '/api/reports/share', { repositoryId: s.repositoryId })).body.path as string).split('/').at(-1)!
  await db().update(reportShares).set({ createdAt: new Date(Date.now() - 366 * 86_400_000) }).where(eq(reportShares.createdBy, reader.userId))
  expect((await reader.get(`/api/reports/shared/${token}`)).status).toBe(404)
})

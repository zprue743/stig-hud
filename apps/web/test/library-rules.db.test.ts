import { expect, test } from 'vitest'
import { anonymous, signInAs } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedBasics } from './helpers/seed'

const db = useTestDb()
// The fixture benchmark: V-222400 (SAML validity, high), V-222576 (session cookie, medium), V-222653 (coding standards, not scannable).

test('rules are found by text, ID, severity, CCI and family', async () => {
  const s = await seedBasics(db())
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const all = await viewer.get('/api/library/rules')
  expect(all.status).toBe(200)
  expect(all.body.version).toMatchObject({ id: s.versionId })
  expect(all.body.rules.length).toBeGreaterThanOrEqual(3)
  const cookie = all.body.rules.find((r: { groupId: string }) => r.groupId === 'V-222576')
  expect(cookie).toEqual({ groupId: 'V-222576', stigId: expect.stringMatching(/^APSC-DV-/), severity: 'medium', title: expect.any(String), family: expect.any(String), ccis: expect.any(Array) })

  const byText = await viewer.get(`/api/library/rules?q=${encodeURIComponent(cookie.title.split(' ').slice(0, 3).join(' ').toLowerCase())}`)
  expect(byText.body.rules.map((r: { groupId: string }) => r.groupId)).toContain('V-222576')
  expect((await viewer.get('/api/library/rules?q=V-222400')).body.rules.map((r: { groupId: string }) => r.groupId)).toEqual(['V-222400'])
  expect((await viewer.get(`/api/library/rules?q=${cookie.stigId}`)).body.rules).toHaveLength(1)
  const high = await viewer.get('/api/library/rules?severity=high')
  expect(high.body.rules.length).toBeGreaterThan(0)
  expect(high.body.rules.every((r: { severity: string }) => r.severity === 'high')).toBe(true)
  expect((await viewer.get(`/api/library/rules?cci=${cookie.ccis[0]}`)).body.rules.map((r: { groupId: string }) => r.groupId)).toContain('V-222576')
  const family = await viewer.get(`/api/library/rules?family=${cookie.family}`)
  expect(family.body.rules.every((r: { family: string }) => r.family === cookie.family)).toBe(true)
  expect((await viewer.get('/api/library/rules?q=no-rule-says-this-zzz')).body.rules).toEqual([])
})

test('one rule comes with its full text and how the pack checks it', async () => {
  const s = await seedBasics(db())
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  const rule = await viewer.get(`/api/library/rules/V-222576?versionId=${s.versionId}`)
  expect(rule.status).toBe(200)
  expect(rule.body).toMatchObject({ groupId: 'V-222576', severity: 'medium', checkText: expect.any(String), fixText: expect.any(String), discussion: expect.any(String), family: expect.any(String), methods: expect.any(Array), scannable: true })
  expect((await viewer.get('/api/library/rules/V-222653')).body.scannable).toBe(false)
  expect((await viewer.get('/api/library/rules/V-999999')).status).toBe(404)
  expect((await viewer.get('/api/library/rules/V-222576?versionId=00000000-0000-7000-8000-000000000000')).status).toBe(404)
})

test('the rule library needs sign-in and a team', async () => {
  await seedBasics(db())
  expect((await anonymous.get('/api/library/rules')).status).toBe(401)
  expect((await (await signInAs(db(), {})).get('/api/library/rules')).status).toBe(403)
})

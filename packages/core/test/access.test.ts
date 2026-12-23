import { expect, test } from 'vitest'
import { can, effectiveAccess, grantsFromGroups, highestRole, MIN_ROLE, type Access } from '../src/access'

const acc = (teams: Access['teams'], isAdmin = false): Access => ({ userId: 'u', isAdmin, teams })

test('each action has the lowest role the spec gives it', () => {
  expect(MIN_ROLE).toMatchObject({
    'report.read': 'report_reader', 'poam.export': 'report_reader',
    'team.read': 'viewer', 'checklist.export': 'viewer',
    'item.decide': 'reviewer', 'scan.run': 'reviewer', 'fix.draft': 'reviewer', 'checklist.import': 'reviewer',
    'team.manage': 'lead', 'repository.connect': 'lead',
  })
})

test('a report reader reads reports and nothing technical', () => {
  const a = acc({ A: 'report_reader' })
  expect(can(a, 'report.read', 'A')).toBe(true)
  expect(can(a, 'poam.export', 'A')).toBe(true)
  expect(can(a, 'team.read', 'A')).toBe(false)
})

test('a viewer reads and cannot decide; a reviewer decides only in their own team', () => {
  expect(can(acc({ A: 'viewer' }), 'team.read', 'A')).toBe(true)
  expect(can(acc({ A: 'viewer' }), 'item.decide', 'A')).toBe(false)
  const r = acc({ A: 'reviewer' })
  expect(can(r, 'item.decide', 'A')).toBe(true)
  expect(can(r, 'team.manage', 'A')).toBe(false)
  for (const action of Object.keys(MIN_ROLE) as (keyof typeof MIN_ROLE)[]) expect(can(r, action, 'B')).toBe(false)
})

test('without a team, a team action asks whether the person can do it anywhere', () => {
  expect(can(acc({ A: 'reviewer' }), 'item.decide')).toBe(true)
  expect(can(acc({ A: 'viewer' }), 'item.decide')).toBe(false)
  expect(can(acc({}), 'report.read')).toBe(false)
})

test('an admin can do everything everywhere, and admin-only actions are theirs alone', () => {
  const admin = acc({}, true)
  expect(can(admin, 'item.decide', 'B')).toBe(true)
  expect(can(admin, 'installation.manage')).toBe(true)
  expect(can(admin, 'repository.move', 'A')).toBe(true)
  const lead = acc({ A: 'lead' })
  expect(can(lead, 'installation.manage')).toBe(false)
  expect(can(lead, 'repository.move', 'A')).toBe(false)
  expect(can(lead, 'repository.connect', 'A')).toBe(true)
})

test('the library is readable by anyone with at least one role', () => {
  expect(can(acc({ A: 'report_reader' }), 'library.read')).toBe(true)
  expect(can(acc({}), 'library.read')).toBe(false)
  expect(can(acc({}, true), 'library.read')).toBe(true)
})

test('highestRole picks the strongest', () => {
  expect(highestRole(['viewer', 'lead', 'report_reader'])).toBe('lead')
  expect(highestRole([])).toBeNull()
})

test('a grant for all teams applies to each team, and a stronger team grant wins there', () => {
  const a = effectiveAccess({ userId: 'u', isAdmin: false, grants: [{ teamId: null, role: 'viewer' }, { teamId: 'A', role: 'lead' }], teamIds: ['A', 'B'] })
  expect(a.teams).toEqual({ A: 'lead', B: 'viewer' })
  expect(effectiveAccess({ userId: 'u', isAdmin: false, grants: [{ teamId: 'gone', role: 'lead' }], teamIds: ['A'] }).teams).toEqual({})
})

const mappings = [
  { groupPath: '/ASTRA/Payments/Developers', teamId: 'pay', role: 'reviewer' as const },
  { groupPath: '/ASTRA/Leadership', teamId: null, role: 'report_reader' as const },
  { groupPath: '/ASTRA/Admins', teamId: null, role: 'admin' as const },
]
test('groups map to grants', () => {
  expect(grantsFromGroups(['/ASTRA/Payments/Developers', '/ASTRA/Leadership'], mappings)).toEqual({
    isAdmin: false,
    grants: [{ teamId: 'pay', role: 'reviewer' }, { teamId: null, role: 'report_reader' }],
  })
})
test('an admin group sets the admin flag, and no matching group gives nothing', () => {
  expect(grantsFromGroups(['/ASTRA/Admins'], mappings)).toEqual({ isAdmin: true, grants: [] })
  expect(grantsFromGroups(['/Other'], mappings)).toEqual({ isAdmin: false, grants: [] })
})
test('group names are compared exactly', () => {
  expect(grantsFromGroups(['/ASTRA/Admins-test', '/astra/admins', '/ASTRA/Admins/'], mappings).isAdmin).toBe(false)
})

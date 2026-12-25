import { and, eq } from 'drizzle-orm'
import { exportCkl, exportCklb, parseChecklistFile, parseXccdf, type ChecklistDoc, type ItemState } from '@astra/core'
import { expect, test } from 'vitest'
import { auditLog, checklistItems, evidence, itemEvents } from '../server/db/schema'
import { signInAs, type Client } from './helpers/app'
import { useTestDb } from './helpers/db'
import { miniXccdf, nextReleaseXccdf, seedBasics, seedNextRelease, seedRepo, seedTeam } from './helpers/seed'

const db = useTestDb()
const bench = parseXccdf(miniXccdf)

async function setup() {
  const s = await seedBasics(db())
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const made = await reviewer.send('POST', '/api/checklists', { repositoryId: s.repositoryId, versionId: s.versionId })
  expect(made.status).toBe(200)
  const checklistId: string = made.body.id
  const items = (await reviewer.get(`/api/checklists/${checklistId}/items`)).body as { id: string; groupId: string; status: string; severity: string; version: number }[]
  const id = (groupId: string) => items.find((i) => i.groupId === groupId)!.id
  return { ...s, reviewer, checklistId, items, id }
}
const decide = (c: Client, itemId: string, body: Record<string, unknown>) => c.send('PUT', `/api/items/${itemId}/decision`, { findingDetails: '', comments: '', ...body })
const item = (groupId: string, p: Partial<ItemState> = {}): ItemState => ({
  groupId, status: 'not_reviewed', findingDetails: '', comments: '', severityOverride: null, overrideJustification: '', needsRereview: false, ...p,
})
function fileOf(items: ItemState[], p: Partial<ChecklistDoc> = {}, format: 'cklb' | 'ckl' = 'cklb'): File {
  const doc: ChecklistDoc = {
    benchmarkTitle: bench.title, version: bench.version, release: bench.release,
    target: { hostName: 'app', fqdn: '', role: 'None', comments: '' }, rules: bench.rules, items, ...p,
  }
  return new File([format === 'cklb' ? exportCklb(doc) : exportCkl(doc)], `existing.${format}`)
}
function form(fields: Record<string, string | File>): FormData {
  const f = new FormData()
  for (const [k, v] of Object.entries(fields)) f.append(k, v)
  return f
}
const answered: ItemState[] = [
  item('V-222400', { status: 'open', findingDetails: 'Assertions never expire.' }),
  item('V-222576', { status: 'not_a_finding', comments: 'Checked by hand.' }),
  item('V-222653'),
]

test('items can be filtered by status and severity', async () => {
  const s = await setup()
  await decide(s.reviewer, s.id('V-222400'), { status: 'open', findingDetails: 'Broken.' })
  await decide(s.reviewer, s.id('V-222576'), { status: 'open', findingDetails: 'Also broken.' })
  const r = await s.reviewer.get(`/api/checklists/${s.checklistId}/items?status=open&severity=high`)
  expect(r.body.map((i: { groupId: string }) => i.groupId)).toEqual(['V-222400'])
  const both = await s.reviewer.get(`/api/checklists/${s.checklistId}/items?status=open,not_reviewed&q=222653`)
  expect(both.body.map((i: { groupId: string }) => i.groupId)).toEqual(['V-222653'])
  expect((await s.reviewer.get(`/api/checklists/${s.checklistId}/items?status=nonsense`)).status).toBe(400)
})

test('a decision that breaks the rules answers 422 with the error codes, and a valid one is saved', async () => {
  const s = await setup()
  const bad = await decide(s.reviewer, s.id('V-222400'), { status: 'open' })
  expect(bad.status).toBe(422)
  expect(bad.body.data.errors).toEqual(['finding_details_required'])
  const ok = await decide(s.reviewer, s.id('V-222400'), { status: 'open', findingDetails: 'Assertions never expire.' })
  expect(ok.status).toBe(200)
  const detail = (await s.reviewer.get(`/api/items/${s.id('V-222400')}`)).body
  expect(detail.status).toBe('open')
  expect(detail.findingDetails).toBe('Assertions never expire.')
  expect(detail.rule.checkText).toContain('Placeholder check')
  expect(detail.events.map((e: { kind: string }) => e.kind)).toEqual(['status_changed'])
})

test('a decision made on a stale copy of the item answers 409', async () => {
  const s = await setup()
  const first = s.items.find((i) => i.groupId === 'V-222400')!
  expect((await decide(s.reviewer, first.id, { status: 'open', findingDetails: 'One.', expectedVersion: first.version })).status).toBe(200)
  expect((await decide(s.reviewer, first.id, { status: 'open', findingDetails: 'Two.', expectedVersion: first.version })).status).toBe(409)
})

test('a viewer can read and export and cannot decide, import or add evidence', async () => {
  const s = await setup()
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  expect((await viewer.get(`/api/checklists/${s.checklistId}/items`)).status).toBe(200)
  expect((await viewer.get(`/api/checklists/${s.checklistId}/export?format=cklb`)).status).toBe(200)
  expect((await decide(viewer, s.id('V-222400'), { status: 'open', findingDetails: 'x' })).status).toBe(403)
  expect((await viewer.send('POST', `/api/items/${s.id('V-222400')}/evidence`, { kind: 'note', note: 'x' })).status).toBe(403)
  expect((await viewer.upload(`/api/checklists/${s.checklistId}/import-preview`, form({ file: fileOf(answered) }))).status).toBe(403)
  const reader = await signInAs(db(), { teams: { [s.teamId]: 'report_reader' } })
  expect((await reader.get(`/api/checklists/${s.checklistId}/items`)).status).toBe(403)
})

test('another team\'s checklist, items and evidence answer 404 on every route', async () => {
  const s = await setup()
  const other = await seedTeam(db(), 'Other')
  const outsider = await signInAs(db(), { teams: { [other]: 'lead' } })
  const itemId = s.id('V-222400')
  const ev = await s.reviewer.send('POST', `/api/items/${itemId}/evidence`, { kind: 'note', note: 'Seen in review.' })
  const gets = [
    `/api/checklists?repositoryId=${s.repositoryId}`, `/api/checklists/${s.checklistId}/items`, `/api/checklists/${s.checklistId}/summary`,
    `/api/checklists/${s.checklistId}/export?format=csv`, `/api/items/${itemId}`, `/api/evidence/${ev.body.id}/file`,
  ]
  for (const url of gets) expect([url, (await outsider.get(url)).status]).toEqual([url, 404])
  expect((await decide(outsider, itemId, { status: 'open', findingDetails: 'x' })).status).toBe(404)
  expect((await outsider.send('POST', `/api/items/${itemId}/evidence`, { kind: 'note', note: 'x' })).status).toBe(404)
  expect((await outsider.send('POST', '/api/checklists', { repositoryId: s.repositoryId, versionId: s.versionId })).status).toBe(404)
  expect((await outsider.upload(`/api/checklists/${s.checklistId}/import-preview`, form({ file: fileOf(answered) }))).status).toBe(404)
  expect((await outsider.upload(`/api/checklists/${s.checklistId}/import`, form({ file: fileOf(answered), groupIds: '[]' }))).status).toBe(404)
  expect((await outsider.upload('/api/checklists/from-file', form({ repositoryId: s.repositoryId, file: fileOf(answered) }))).status).toBe(404)
  expect((await outsider.send('POST', `/api/checklists/${s.checklistId}/upgrade`, { toVersionId: s.versionId })).status).toBe(404)
})

test.each(['cklb', 'ckl'] as const)('the %s export reads back to the same items and is written to the audit log', async (format) => {
  const s = await setup()
  await decide(s.reviewer, s.id('V-222400'), { status: 'open', findingDetails: 'Assertions never expire.', comments: 'Ticket 12.' })
  await decide(s.reviewer, s.id('V-222653'), { status: 'not_applicable', comments: 'Vendor product.', severityOverride: 'low', overrideJustification: 'Internal only.' })
  const r = await s.reviewer.get(`/api/checklists/${s.checklistId}/export?format=${format}`)
  expect(r.status).toBe(200)
  expect(r.headers.get('content-disposition')).toMatch(new RegExp(`attachment; filename=".+\\.${format}"`))
  const parsed = parseChecklistFile(r.text)
  expect([parsed.version, parsed.release]).toEqual([bench.version, bench.release])
  expect(parsed.items).toEqual([
    item('V-222400', { status: 'open', findingDetails: 'Assertions never expire.', comments: 'Ticket 12.' }),
    item('V-222576'),
    item('V-222653', { status: 'not_applicable', comments: 'Vendor product.', severityOverride: 'low', overrideJustification: 'Internal only.' }),
  ])
  const log = await db().select().from(auditLog).where(eq(auditLog.action, 'checklist.exported'))
  expect(log).toHaveLength(1)
  expect(log[0]).toMatchObject({ actor: s.reviewer.userId, teamId: s.teamId, detail: { format, checklistId: s.checklistId } })
})

test('the CSV export has a header and one row per rule', async () => {
  const s = await setup()
  await decide(s.reviewer, s.id('V-222400'), { status: 'open', findingDetails: 'Line one,\nline "two".', comments: '=cmd' })
  const r = await s.reviewer.get(`/api/checklists/${s.checklistId}/export?format=csv`)
  expect(r.headers.get('content-type')).toContain('text/csv')
  expect(r.text.split('\n')[0]).toBe('Group ID,STIG ID,Severity,Status,Title,Finding details,Comments')
  expect(r.text).toContain('V-222400,APSC-DV-000200,CAT I,Open,')
  expect(r.text).toContain('"Line one,\nline ""two""."')
  expect(r.text).toContain("'=cmd")
  expect(r.text.match(/^V-\d+,/gm)).toHaveLength(3)
})

test('an import previews every change and applies only the confirmed rules, as imported events', async () => {
  const s = await setup()
  const file = fileOf(answered)
  const preview = await s.reviewer.upload(`/api/checklists/${s.checklistId}/import-preview`, form({ file }))
  expect(preview.status).toBe(200)
  expect(preview.body).toMatchObject({ fileName: 'existing.cklb', format: 'cklb', versionMismatch: false, unmatched: [] })
  expect(preview.body.changes.map((c: { groupId: string }) => c.groupId)).toEqual(['V-222400', 'V-222576'])
  expect(preview.body.changes[0]).toMatchObject({ title: expect.any(String), from: { status: 'not_reviewed' }, to: { status: 'open' } })
  const before = (await s.reviewer.get(`/api/items/${s.id('V-222576')}`)).body
  expect(before.status).toBe('not_reviewed')

  const applied = await s.reviewer.upload(`/api/checklists/${s.checklistId}/import`, form({ file: fileOf(answered), groupIds: JSON.stringify(['V-222400', 'V-999999']) }))
  expect(applied.body).toEqual({ applied: 1 })
  expect((await s.reviewer.get(`/api/items/${s.id('V-222400')}`)).body).toMatchObject({ status: 'open', findingDetails: 'Assertions never expire.' })
  expect((await s.reviewer.get(`/api/items/${s.id('V-222576')}`)).body.status).toBe('not_reviewed')
  const events = await db().select().from(itemEvents).where(eq(itemEvents.kind, 'imported'))
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ checklistItemId: s.id('V-222400'), actor: s.reviewer.userId, payload: { from: 'not_reviewed', to: 'open', fileName: 'existing.cklb' } })
})

test('an import preview lists rules the checklist does not have and reports a different version', async () => {
  const s = await setup()
  const file = fileOf([...answered, item('V-111111', { status: 'open', findingDetails: 'x' })], { release: 2, rules: [...bench.rules, { ...bench.rules[0]!, groupId: 'V-111111', ruleId: 'SV-111111r1_rule' }] })
  const preview = await s.reviewer.upload(`/api/checklists/${s.checklistId}/import-preview`, form({ file }))
  expect(preview.body.unmatched).toEqual(['V-111111'])
  expect(preview.body.versionMismatch).toBe(true)
  expect((await s.reviewer.upload(`/api/checklists/${s.checklistId}/import-preview`, form({ file: new File(['hello'], 'notes.txt') }))).status).toBe(400)
})

async function fresh() {
  const s = await seedBasics(db())
  const reviewer = await signInAs(db(), { teams: { [s.teamId]: 'reviewer' } })
  const fromFile = (file: File, repositoryId = s.repositoryId) => reviewer.upload('/api/checklists/from-file', form({ repositoryId, file }))
  return { ...s, reviewer, fromFile }
}

test('a checklist file creates a filled-in checklist with one imported event per answered item', async () => {
  const s = await fresh()
  const r = await s.fromFile(fileOf(answered, {}, 'ckl'))
  expect(r.status).toBe(200)
  expect(r.body).toMatchObject({ versionId: s.versionId, matched: 3, unmatched: [], flagged: [], upgradeAvailable: false, skippedStigs: [] })
  const items = (await s.reviewer.get(`/api/checklists/${r.body.checklistId}/items`)).body
  expect(items.map((i: { status: string }) => i.status)).toEqual(['open', 'not_a_finding', 'not_reviewed'])
  const events = await db().select().from(itemEvents).where(eq(itemEvents.kind, 'imported'))
  expect(events).toHaveLength(2)
  expect(events.every((e) => (e.payload as { fileName: string }).fileName === 'existing.ckl')).toBe(true)
  expect((await s.reviewer.get(`/api/checklists/${r.body.checklistId}/summary`)).body.checklist.target.hostName).toBe('app')
})

test('an imported Not a finding counts as set by hand and gets a review date', async () => {
  const s = await fresh()
  const r = await s.fromFile(fileOf(answered))
  const [naf] = await db().select().from(checklistItems).where(and(eq(checklistItems.checklistId, r.body.checklistId), eq(checklistItems.groupId, 'V-222576')))
  expect(naf).toMatchObject({ decidedManually: true, reviewedBy: s.reviewer.userId })
  const days = (naf!.reviewDueAt!.getTime() - naf!.reviewedAt!.getTime()) / 86_400_000
  expect(Math.round(days)).toBe(90)
  const [open] = await db().select().from(checklistItems).where(and(eq(checklistItems.checklistId, r.body.checklistId), eq(checklistItems.groupId, 'V-222400')))
  expect(open!.reviewDueAt).toBeNull()
  expect(open!.openedAt).not.toBeNull()
})

test('a file from a release the library lacks imports onto the closest one and flags changed rule revisions', async () => {
  const s = await fresh()
  const next = parseXccdf(nextReleaseXccdf())
  const items = [item('V-222400', { status: 'open', findingDetails: 'Broken.' }), item('V-222576', { status: 'not_a_finding', comments: 'Fine.' }), item('V-299999', { status: 'open', findingDetails: 'New rule.' })]
  const r = await s.fromFile(fileOf(items, { rules: next.rules, release: next.release }))
  expect(r.body).toMatchObject({ versionId: s.versionId, matched: 2, unmatched: ['V-299999'], flagged: ['V-222576'], upgradeAvailable: false })
  const [flagged] = await db().select().from(checklistItems).where(and(eq(checklistItems.checklistId, r.body.checklistId), eq(checklistItems.groupId, 'V-222576')))
  expect(flagged).toMatchObject({ status: 'not_a_finding', needsRereview: true, rereviewReason: 'rule_changed' })
})

test('importing onto an older release says an upgrade is available', async () => {
  const s = await fresh()
  await seedNextRelease(db())
  const r = await s.fromFile(fileOf(answered))
  expect(r.body).toMatchObject({ versionId: s.versionId, upgradeAvailable: true })
})

test('a CKLB with two STIGs imports the one the library knows and lists the other as skipped', async () => {
  const s = await fresh()
  const known = JSON.parse(await fileOf(answered).text())
  const other = JSON.parse(await fileOf([item('V-1', { status: 'open', findingDetails: 'x' })], {
    benchmarkTitle: 'Some Other STIG', rules: [{ ...bench.rules[0]!, groupId: 'V-1', ruleId: 'SV-1r1_rule' }],
  }).text())
  const both = new File([JSON.stringify({ ...known, stigs: [...other.stigs, ...known.stigs] })], 'two.cklb')
  const r = await s.fromFile(both)
  expect(r.body).toMatchObject({ matched: 3, skippedStigs: ['Some Other STIG'] })
  const none = await s.fromFile(new File([JSON.stringify(other)], 'other.cklb'), await seedRepo(db(), s.teamId))
  expect(none.status).toBe(400)
  expect(none.body.statusMessage).toContain('Some Other STIG')
})

test('a file for a repository that already has a checklist for that benchmark answers 409 and points to the merge import', async () => {
  const s = await setup()
  const r = await s.reviewer.upload('/api/checklists/from-file', form({ repositoryId: s.repositoryId, file: fileOf(answered) }))
  expect(r.status).toBe(409)
  expect(r.body.data).toEqual({ checklistId: s.checklistId })
})

test('evidence can be a link, a note or a file up to 10 MB, and a file downloads again', async () => {
  const s = await setup()
  const itemId = s.id('V-222576')
  expect((await s.reviewer.send('POST', `/api/items/${itemId}/evidence`, { kind: 'link', url: 'https://example.test/scan', note: 'Scan report' })).status).toBe(200)
  expect((await s.reviewer.send('POST', `/api/items/${itemId}/evidence`, { kind: 'link', url: 'javascript:alert(1)' })).status).toBe(400)
  const up = await s.reviewer.upload(`/api/items/${itemId}/evidence`, form({ file: new File(['%PDF-1.7 report'], 'report.pdf'), note: 'Pen test' }))
  expect(up.status).toBe(200)
  const big = await s.reviewer.upload(`/api/items/${itemId}/evidence`, form({ file: new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'big.bin') }))
  expect(big.status).toBe(413)
  const detail = (await s.reviewer.get(`/api/items/${itemId}`)).body
  expect(detail.evidence.map((e: { kind: string }) => e.kind).sort()).toEqual(['file', 'link'])
  expect(JSON.stringify(detail)).not.toContain('fileBytes')
  const file = await s.reviewer.get(`/api/evidence/${up.body.id}/file`)
  expect(file.text).toBe('%PDF-1.7 report')
  expect(file.headers.get('content-disposition')).toBe('attachment; filename="report.pdf"')
  expect(file.headers.get('x-content-type-options')).toBe('nosniff')
  // With evidence attached, Not a finding needs no comment.
  expect((await decide(s.reviewer, itemId, { status: 'not_a_finding' })).status).toBe(200)
})

test('evidence a person attached can be removed, content and all, and the history says so', async () => {
  const s = await setup()
  const itemId = s.id('V-222576')
  const add = async (name: string) => (await s.reviewer.upload(`/api/items/${itemId}/evidence`, form({ file: new File(['private'], name) }))).body.id as string
  const first = await add('Prüfung.pdf')
  expect((await s.reviewer.get(`/api/evidence/${first}/file`)).headers.get('content-disposition')).toContain("filename*=UTF-8''Pr%C3%BCfung.pdf")
  const viewer = await signInAs(db(), { teams: { [s.teamId]: 'viewer' } })
  expect((await viewer.send('DELETE', `/api/evidence/${first}`)).status).toBe(403)
  await decide(s.reviewer, itemId, { status: 'not_a_finding' })
  // The answer rests on this file alone, so it cannot simply disappear.
  expect((await s.reviewer.send('DELETE', `/api/evidence/${first}`)).status).toBe(409)
  await s.reviewer.send('POST', `/api/items/${itemId}/evidence`, { kind: 'note', note: 'Checked by hand.' })
  expect((await s.reviewer.send('DELETE', `/api/evidence/${first}`)).status).toBe(200)
  expect((await s.reviewer.get(`/api/evidence/${first}/file`)).status).toBe(404)
  expect(await db().select().from(evidence).where(eq(evidence.kind, 'file'))).toEqual([])
  const detail = (await s.reviewer.get(`/api/items/${itemId}`)).body
  expect(detail.events.at(-1)).toMatchObject({ kind: 'evidence_removed', payload: { kind: 'file', label: 'Prüfung.pdf' } })
  const [cited] = await db().insert(evidence).values({ checklistItemId: itemId, kind: 'code', path: 'a.ts' }).returning()
  expect((await s.reviewer.send('DELETE', `/api/evidence/${cited!.id}`)).status).toBe(409)
})

test('an address with a malformed ID is not found, never a fault', async () => {
  const admin = await signInAs(db(), { admin: true })
  for (const url of ['/api/teams/nope', '/api/repositories/nope', '/api/teams/nope/poam']) expect((await admin.get(url)).status, url).toBe(404)
  for (const [method, url, body] of [['DELETE', '/api/repositories/nope'], ['PATCH', '/api/admin/people/nope', { active: true }], ['DELETE', '/api/admin/grants/nope'], ['DELETE', '/api/admin/mappings/nope'], ['PATCH', '/api/admin/teams/nope', { archived: true }]] as const) {
    expect((await admin.send(method, url, body)).status, url).toBe(404)
  }
})

test('the summary counts by category and status, counts reviews due and offers a newer release', async () => {
  const s = await setup()
  await decide(s.reviewer, s.id('V-222400'), { status: 'open', findingDetails: 'Broken.' })
  await decide(s.reviewer, s.id('V-222576'), { status: 'not_a_finding', comments: 'Fine.', reviewIntervalDays: 7 })
  const one = (await s.reviewer.get(`/api/checklists/${s.checklistId}/summary`)).body
  expect(one.counts.high.open).toBe(1)
  expect(one.counts.medium).toMatchObject({ not_a_finding: 1, not_reviewed: 1 })
  expect(one.total).toBe(3)
  expect(one.reviews).toEqual({ overdue: 0, dueSoon: 1, flagged: 0 })
  expect(one.checklist).toMatchObject({ id: s.checklistId, state: 'active', version: bench.version, release: bench.release, repositoryId: s.repositoryId })
  expect(one.upgrade).toBeNull()
  expect(one.strip).toHaveLength(3)
  expect(one.strip[0]).toMatchObject({ groupId: 'V-222400', status: 'open', severity: 'high', title: expect.any(String) })
  const newer = await seedNextRelease(db())
  const two = (await s.reviewer.get(`/api/checklists/${s.checklistId}/summary`)).body
  expect(two.upgrade).toMatchObject({ versionId: newer, release: bench.release + 1 })
  const due = await s.reviewer.get(`/api/checklists/${s.checklistId}/items?review=due_soon`)
  expect(due.body.map((i: { groupId: string }) => i.groupId)).toEqual(['V-222576'])
})

test('upgrading through the API archives the old checklist and returns the new one', async () => {
  const s = await setup()
  await decide(s.reviewer, s.id('V-222576'), { status: 'not_a_finding', comments: 'Fine.' })
  const newer = await seedNextRelease(db())
  const r = await s.reviewer.send('POST', `/api/checklists/${s.checklistId}/upgrade`, { toVersionId: newer })
  expect(r.status).toBe(200)
  const list = (await s.reviewer.get(`/api/checklists?repositoryId=${s.repositoryId}`)).body
  expect(list.map((c: { id: string; state: string }) => [c.id, c.state])).toEqual([[r.body.id, 'active'], [s.checklistId, 'archived']])
  const carried = (await s.reviewer.get(`/api/checklists/${r.body.id}/items?review=flagged`)).body
  expect(carried.map((i: { groupId: string }) => i.groupId)).toEqual(['V-222576'])
})

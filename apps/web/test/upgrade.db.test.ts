import { eq } from 'drizzle-orm'
import { parseXccdf } from '@astra/core'
import { expect, test } from 'vitest'
import { checklists, itemEvents } from '../server/db/schema'
import { importBenchmark } from '../server/repos/catalog'
import { addEvidence, createChecklist, decideItem, getItem, listItems, upgradeChecklist } from '../server/repos/checklists'
import { ConflictError } from '../server/utils/errors'
import { useTestDb } from './helpers/db'
import { miniXccdf, seedBasics } from './helpers/seed'

const db = useTestDb()

/** The fixture as its next release: V-222576 has new check text, V-222653 is gone, V-299999 is new. */
function nextRelease(): string {
  const groups = miniXccdf.match(/<Group id="V-222653">[\s\S]*?<\/Group>/)![0]
  return miniXccdf
    .replace(/Release: (\d+)/, (_m, r: string) => `Release: ${Number(r) + 1}`)
    .replace('Placeholder check two.', 'Placeholder check two, reworded with a new step.')
    .replace(groups, groups.replaceAll('222653', '299999').replace('APSC-DV-003215', 'APSC-DV-009999').replace(/<ident system="http:\/\/cyber.mil\/legacy">[^<]*<\/ident>/g, ''))
}

async function setup() {
  const s = await seedBasics(db())
  const reviewer = { userId: s.userId, role: 'reviewer' as const }
  const oldId = await createChecklist(db(), s.repositoryId, s.versionId, { hostName: 'app' })
  const items = await listItems(db(), oldId, {})
  await decideItem(db(), items[0]!.id, reviewer, { status: 'open', findingDetails: 'Broken.', comments: '' }, { commit: 'abc' })
  await addEvidence(db(), items[1]!.id, { kind: 'link', url: 'https://example.test/a' }, s.userId)
  await decideItem(db(), items[1]!.id, reviewer, { status: 'not_a_finding', findingDetails: '', comments: 'Fine.' })
  const xml = nextRelease()
  const next = await importBenchmark(db(), { slug: 'asd', parsed: parseXccdf(xml), xccdf: xml, source: 'upload' })
  expect(next.created).toBe(true)
  return { ...s, reviewer, oldId, items, toVersionId: next.versionId }
}

test('upgradeChecklist archives the old checklist and carries answers, evidence and review facts', async () => {
  const s = await setup()
  const newId = await upgradeChecklist(db(), s.oldId, s.toVersionId, s.userId)
  const [old] = await db().select().from(checklists).where(eq(checklists.id, s.oldId))
  const [fresh] = await db().select().from(checklists).where(eq(checklists.id, newId))
  expect(old!.state).toBe('archived')
  expect(fresh).toMatchObject({ state: 'active', upgradedFromId: s.oldId, benchmarkVersionId: s.toVersionId, target: { hostName: 'app' } })

  const items = await listItems(db(), newId, {})
  expect(items.map((i) => [i.groupId, i.status, i.needsRereview])).toEqual([
    ['V-222400', 'open', false],
    ['V-222576', 'not_a_finding', true],
    ['V-299999', 'not_reviewed', false],
  ])
  const open = await getItem(db(), items[0]!.id)
  expect(open).toMatchObject({ findingDetails: 'Broken.', reviewedBy: s.userId, reviewedCommit: 'abc' })
  expect(open.openedAt).toBeInstanceOf(Date)
  const naf = await getItem(db(), items[1]!.id)
  expect(naf.rereviewReason).toBe('rule_changed')
  expect(naf.reviewDueAt).toBeInstanceOf(Date)
  expect(naf.evidence.map((e) => e.url)).toEqual(['https://example.test/a'])
  expect((await getItem(db(), s.items[1]!.id)).evidence).toHaveLength(1)
})

test('upgradeChecklist writes one upgraded event per item', async () => {
  const s = await setup()
  const newId = await upgradeChecklist(db(), s.oldId, s.toVersionId, s.userId)
  const items = await listItems(db(), newId, {})
  for (const i of items) {
    const ev = await db().select().from(itemEvents).where(eq(itemEvents.checklistItemId, i.id))
    expect(ev.map((e) => e.kind)).toEqual(['upgraded'])
    expect(ev[0]!.actor).toBe(s.userId)
  }
  const changed = await getItem(db(), items[1]!.id)
  expect(changed.events[0]!.payload).toMatchObject({ change: 'changed', fields: ['checkText'], fromChecklistId: s.oldId })
})

test('an archived checklist rejects decisions and a second upgrade', async () => {
  const s = await setup()
  await upgradeChecklist(db(), s.oldId, s.toVersionId, s.userId)
  await expect(decideItem(db(), s.items[0]!.id, s.reviewer, { status: 'not_applicable', findingDetails: '', comments: 'x' })).rejects.toBeInstanceOf(ConflictError)
  await expect(upgradeChecklist(db(), s.oldId, s.toVersionId, s.userId)).rejects.toBeInstanceOf(ConflictError)
})

test('upgrading to the same version or to another benchmark is rejected', async () => {
  const s = await setup()
  await expect(upgradeChecklist(db(), s.oldId, s.versionId, s.userId)).rejects.toBeInstanceOf(ConflictError)
  const other = await importBenchmark(db(), { slug: 'other', parsed: parseXccdf(miniXccdf), xccdf: miniXccdf, source: 'upload' })
  await expect(upgradeChecklist(db(), s.oldId, other.versionId, s.userId)).rejects.toBeInstanceOf(ConflictError)
})

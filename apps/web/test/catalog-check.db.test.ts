import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { desc } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { catalogChecks } from '../server/db/schema'
import { createBundledSource, createDisaSource, disaCandidates, runCatalogCheck, type StigSource } from '../server/jobs/catalog-check'
import { latestVersion, listVersions } from '../server/repos/catalog'
import { lastChecks, releaseChecks } from '../server/repos/catalog-checks'
import { useTestDb } from './helpers/db'

const db = useTestDb()
const mini = readFileSync(path.join(import.meta.dirname, '../../../packages/core/test/fixtures/mini-xccdf.xml'), 'utf8')
const withRelease = (version: number, release: number) =>
  mini.replace('<version>6</version>', `<version>${version}</version>`).replace('Release: 5 ', `Release: ${release} `)
const lastCheck = async () => (await db().select().from(catalogChecks).orderBy(desc(catalogChecks.at)).limit(1))[0]
const fake = (name: StigSource['name'], files: string[]): StigSource => ({ name, fetchNewer: async () => files.map((xccdf) => ({ xccdf })) })

test('candidates are next release and next version', () => {
  expect(disaCandidates('U_ASD', { version: 6, release: 5 })).toEqual([
    'https://dl.dod.cyber.mil/wp-content/uploads/stigs/zip/U_ASD_V6R6_STIG.zip',
    'https://dl.dod.cyber.mil/wp-content/uploads/stigs/zip/U_ASD_V7R1_STIG.zip',
  ])
})

test('disa source ignores 404 and returns a parsable newer file', async () => {
  const calls: string[] = []
  const fetchImpl = (async (url: string | URL) => {
    calls.push(String(url))
    if (String(url).includes('V6R6')) return new Response('missing', { status: 404 })
    const zip = zipSync({ 'x/U_ASD_STIG_V7R1_Manual-xccdf.xml': strToU8(withRelease(7, 1)) })
    return new Response(zip, { status: 200 })
  }) as typeof fetch
  const found = await createDisaSource('U_ASD', fetchImpl).fetchNewer({ version: 6, release: 5 })
  expect(calls).toHaveLength(2)
  expect(found).toHaveLength(1)
  expect(found[0]!.xccdf).toContain('<version>7</version>')
  expect(await createDisaSource('U_ASD', fetchImpl).fetchNewer(null)).toEqual([])
})

test('disa source reports a network failure by throwing', async () => {
  const fetchImpl = (async () => { throw new Error('getaddrinfo ENOTFOUND') }) as unknown as typeof fetch
  await expect(createDisaSource('U_ASD', fetchImpl).fetchNewer({ version: 6, release: 5 })).rejects.toThrow(/ENOTFOUND/)
})

test('check imports a newer version and records new_version', async () => {
  await runCatalogCheck(db(), 'asd', [fake('bundled', [mini])])
  const r = await runCatalogCheck(db(), 'asd', [fake('disa', [withRelease(6, 6)])])
  expect(r.result).toBe('new_version')
  expect(r.versionIds).toHaveLength(1)
  const latest = await latestVersion(db(), 'asd')
  expect([latest!.version, latest!.release, latest!.source]).toEqual([6, 6, 'disa'])
  expect(await lastCheck()).toMatchObject({ source: 'disa', result: 'new_version' })
})

test('check records no_change when nothing is newer', async () => {
  await runCatalogCheck(db(), 'asd', [fake('bundled', [mini])])
  const r = await runCatalogCheck(db(), 'asd', [fake('disa', []), fake('bundled', [mini])])
  expect(r).toEqual({ result: 'no_change', versionIds: [] })
  expect(await listVersions(db(), 'asd')).toHaveLength(1)
  expect(await lastCheck()).toMatchObject({ result: 'no_change' })
})

test('check records error and does not throw when every source throws', async () => {
  const boom: StigSource = { name: 'disa', fetchNewer: async () => { throw new Error('blocked by proxy') } }
  const r = await runCatalogCheck(db(), 'asd', [boom])
  expect(r).toEqual({ result: 'error', versionIds: [] })
  const row = await lastCheck()
  expect(row).toMatchObject({ source: 'disa', result: 'error' })
  expect(row!.detail).toContain('blocked by proxy')
})

test('a failing source does not stop a later source from importing', async () => {
  const boom: StigSource = { name: 'disa', fetchNewer: async () => { throw new Error('offline') } }
  const r = await runCatalogCheck(db(), 'asd', [boom, fake('bundled', [mini])])
  expect(r.result).toBe('new_version')
})

test('a file that does not parse is recorded as an error, not imported', async () => {
  const r = await runCatalogCheck(db(), 'asd', [fake('disa', ['<foo/>'])])
  expect(r.result).toBe('error')
  expect(await listVersions(db(), 'asd')).toHaveLength(0)
})

test('bundled source imports every XCCDF in the directory newer than current', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'astra-catalog-'))
  writeFileSync(path.join(dir, 'a-xccdf.xml'), withRelease(6, 4))
  writeFileSync(path.join(dir, 'b-xccdf.xml'), mini)
  writeFileSync(path.join(dir, 'c-xccdf.xml'), withRelease(6, 6))
  writeFileSync(path.join(dir, 'notes.txt'), 'ignore me')
  const src = createBundledSource(dir)
  expect(await src.fetchNewer(null)).toHaveLength(3)
  expect(await src.fetchNewer({ version: 6, release: 5 })).toHaveLength(1)
  const r = await runCatalogCheck(db(), 'asd', [src])
  expect(r.versionIds).toHaveLength(3)
  expect((await listVersions(db(), 'asd')).map((v) => v.release)).toEqual([6, 5, 4])
})

test('checks that find nothing move the last-checked time and do not add history', async () => {
  await runCatalogCheck(db(), 'asd', [fake('bundled', [mini])])
  const quiet = [fake('disa', []), fake('bundled', [mini])]
  await runCatalogCheck(db(), 'asd', quiet)
  const before = await lastChecks(db())
  await runCatalogCheck(db(), 'asd', quiet)
  const after = await lastChecks(db())
  expect(await db().select().from(catalogChecks)).toHaveLength(3)
  expect((await releaseChecks(db())).map((c) => [c.source, c.detail])).toEqual([['bundled', 'Imported V6R5.']])
  expect(after.map((c) => [c.source, c.result])).toEqual([['bundled', 'no_change'], ['disa', 'no_change']])
  for (const [i, c] of after.entries()) expect(c.at.getTime()).toBeGreaterThan(before[i]!.at.getTime())
})

test('repeated failures keep one row and remember when the source last answered', async () => {
  const boom: StigSource = { name: 'disa', fetchNewer: async () => { throw new Error('offline') } }
  await runCatalogCheck(db(), 'asd', [boom])
  expect(await lastChecks(db())).toMatchObject([{ source: 'disa', result: 'error', detail: 'offline', answeredAt: null }])
  await runCatalogCheck(db(), 'asd', [fake('disa', [])])
  const [ok] = await lastChecks(db())
  await runCatalogCheck(db(), 'asd', [boom])
  await runCatalogCheck(db(), 'asd', [boom])
  expect(await db().select().from(catalogChecks)).toHaveLength(2)
  expect(await lastChecks(db())).toMatchObject([{ source: 'disa', result: 'error', answeredAt: ok!.at }])
  expect(await releaseChecks(db())).toEqual([])
})

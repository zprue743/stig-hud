import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseXccdf } from '@astra/core'
import { expect, test } from 'vitest'
import { getRules, importBenchmark, latestVersion, listVersions, slugForTitle } from '../server/repos/catalog'
import { useTestDb } from './helpers/db'

const db = useTestDb()
const mini = readFileSync(path.join(import.meta.dirname, '../../../packages/core/test/fixtures/mini-xccdf.xml'), 'utf8')

test('imports a benchmark and returns its rules in file order', async () => {
  const parsed = parseXccdf(mini)
  const r = await importBenchmark(db(), { slug: 'asd', parsed, xccdf: mini, source: 'bundled' })
  expect(r.created).toBe(true)
  const rules = await getRules(db(), r.versionId)
  expect(rules.map((x) => x.groupId)).toEqual(['V-222400', 'V-222576', 'V-222653'])
  expect(rules.map((x) => x.contentHash)).toEqual(parsed.rules.map((x) => x.contentHash))
  expect(rules[0]).toEqual(parsed.rules[0])
})

test('importing the same file again is a no-op', async () => {
  const parsed = parseXccdf(mini)
  const a = await importBenchmark(db(), { slug: 'asd', parsed, xccdf: mini, source: 'bundled' })
  const b = await importBenchmark(db(), { slug: 'asd', parsed, xccdf: mini, source: 'disa' })
  expect(b).toEqual({ versionId: a.versionId, created: false })
  expect(await listVersions(db(), 'asd')).toHaveLength(1)
})

test('latestVersion orders by version then release', async () => {
  const parsed = parseXccdf(mini)
  for (const [version, release] of [[6, 5], [6, 10], [5, 30]] as const) {
    const xccdf = `${mini}<!-- ${version}.${release} -->`
    await importBenchmark(db(), { slug: 'asd', parsed: { ...parsed, version, release }, xccdf, source: 'upload' })
  }
  const latest = await latestVersion(db(), 'asd')
  expect([latest!.version, latest!.release]).toEqual([6, 10])
  expect(await latestVersion(db(), 'nope')).toBeNull()
})

test('listVersions reports the rule count and filters by slug', async () => {
  const parsed = parseXccdf(mini)
  await importBenchmark(db(), { slug: 'asd', parsed, xccdf: mini, source: 'bundled' })
  await importBenchmark(db(), { slug: 'other', parsed: { ...parsed, title: 'Other' }, xccdf: `${mini} `, source: 'upload' })
  const all = await listVersions(db())
  expect(all).toHaveLength(2)
  const asd = await listVersions(db(), 'asd')
  expect(asd).toHaveLength(1)
  expect(asd[0]).toMatchObject({ ruleCount: 3, version: 6, release: 5, releaseDate: '2025-10-01', source: 'bundled', slug: 'asd' })
})

test('an uploaded release joins the benchmark that already has its title', async () => {
  const parsed = parseXccdf(mini)
  await importBenchmark(db(), { slug: 'asd', parsed, xccdf: mini, source: 'bundled' })
  expect(await slugForTitle(db(), `  ${parsed.title.toUpperCase()} `)).toBe('asd')
  expect(await slugForTitle(db(), 'Some Other STIG')).toBeNull()
})

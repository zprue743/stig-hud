import { readFileSync } from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { enabledSources } from '../server/utils/stig-sources'
import { readStigUpload, slugify } from '../server/utils/upload'

const mini = readFileSync(path.join(import.meta.dirname, '../../../packages/core/test/fixtures/mini-xccdf.xml'), 'utf8')

test('slugify drops the boilerplate words of a STIG title', () => {
  expect(slugify('Application Security and Development Security Technical Implementation Guide')).toBe('application-security-and-development')
  expect(slugify('  ')).toBe('stig')
})
test('reads an XML upload and a zip upload', async () => {
  expect((await readStigUpload('x.xml', strToU8(mini))).parsed.rules).toHaveLength(3)
  const zip = zipSync({ 'a/U_X_Manual-xccdf.xml': strToU8(mini) })
  expect((await readStigUpload('x.zip', zip)).parsed.version).toBe(6)
  expect((await readStigUpload('renamed.bin', zip)).parsed.version).toBe(6)
})
test('enabledSources reads the list and defaults to all three', () => {
  expect(enabledSources(undefined)).toEqual(['disa', 'bundled', 'upload'])
  expect(enabledSources('bundled, upload')).toEqual(['bundled', 'upload'])
  expect(enabledSources('nonsense')).toEqual([])
})

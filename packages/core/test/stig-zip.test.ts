import { readFileSync } from 'node:fs'
import path from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { expect, test } from 'vitest'
import { extractXccdfFromZip, StigZipError } from '../src/index'

const mini = readFileSync(path.join(import.meta.dirname, 'fixtures/mini-xccdf.xml'), 'utf8')

test('extracts the XCCDF from a flat zip', async () => {
  const zip = zipSync({ 'U_ASD_V6R5_Manual_STIG/readme.txt': strToU8('hi'), 'U_ASD_V6R5_Manual_STIG/U_ASD_STIG_V6R5_Manual-xccdf.xml': strToU8(mini) })
  expect(await extractXccdfFromZip(zip)).toBe(mini)
})
test('extracts XCCDF from a nested zip', async () => {
  const innerZip = zipSync({ 'U_ASD_STIG_V6R5_Manual-xccdf.xml': strToU8(mini) })
  const zip = zipSync({ 'U_ASD_V6R5_STIG/overview.pdf': strToU8('%PDF'), 'U_ASD_V6R5_STIG/U_ASD_V6R5_Manual_STIG.zip': innerZip })
  expect(await extractXccdfFromZip(zip)).toBe(mini)
})
test('rejects a zip with no XCCDF and bytes that are not a zip', async () => {
  await expect(extractXccdfFromZip(zipSync({ 'a.txt': strToU8('x') }))).rejects.toThrow(StigZipError)
  await expect(extractXccdfFromZip(strToU8('not a zip'))).rejects.toThrow(StigZipError)
})

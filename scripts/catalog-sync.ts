// Looks for an ASD STIG release newer than the newest bundled one and writes it into packs/asd/catalog.
// Exits 0 whether or not something was found, and prints the new file name when there is one.
//   pnpm dlx tsx scripts/catalog-sync.ts
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { parseXccdf } from '../packages/core/src/index'
import { createBundledSource, createDisaSource } from '../apps/web/server/jobs/catalog-check'

const packDir = path.join(import.meta.dirname, '..', 'packs', 'asd')
const pack = parse(readFileSync(path.join(packDir, 'pack.yaml'), 'utf8')) as { downloadStem: string }
const catalogDir = path.join(packDir, 'catalog')

const bundled = (await createBundledSource(catalogDir).fetchNewer(null)).map((f) => parseXccdf(f.xccdf))
const current = bundled.at(-1) ?? null
if (!current) {
  console.log('No bundled release found; nothing to compare against.')
  process.exit(0)
}
try {
  const found = await createDisaSource(pack.downloadStem).fetchNewer(current)
  if (found.length === 0) console.log(`No release newer than V${current.version}R${current.release}.`)
  for (const { xccdf } of found) {
    const p = parseXccdf(xccdf)
    const name = `${pack.downloadStem}_STIG_V${p.version}R${p.release}_Manual-xccdf.xml`
    writeFileSync(path.join(catalogDir, name), xccdf)
    console.log(name)
  }
} catch (e) {
  console.log(`Could not reach DISA: ${(e as Error).message}`)
}

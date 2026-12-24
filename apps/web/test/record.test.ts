import { EMPTY_TARGET, FACTS, parseChecklistFile, parseXccdf, type ChecklistDoc, type Fact, type FactValue } from '@astra/core'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { recordFiles } from '../server/codehost/record'

const xccdf = readFileSync(path.join(import.meta.dirname, '../../../packages/core/test/fixtures/mini-xccdf.xml'), 'utf8')
const parsed = parseXccdf(xccdf)
const doc: ChecklistDoc = {
  benchmarkTitle: parsed.title, version: parsed.version, release: parsed.release, releaseDate: parsed.releaseDate, target: { ...EMPTY_TARGET, hostName: 'payments-api' }, rules: parsed.rules,
  items: parsed.rules.map((r, i) => ({ groupId: r.groupId, status: i === 0 ? 'open' as const : 'not_reviewed' as const, findingDetails: i === 0 ? 'Assertions are accepted without a validity period.\nsrc/saml.ts:10-12 @ abc' : '', comments: '', severityOverride: null, overrideJustification: '' })),
}
const facts = Object.fromEntries(FACTS.map((f) => [f, { value: (f === 'saml' ? 'yes' : f === 'pii' ? 'no' : 'unknown') as FactValue, locked: f === 'saml' }])) as Record<Fact, { value: FactValue; locked: boolean }>
const profile = { facts, notes: 'An Express API behind a gateway.\nSessions live in Redis.' }
const files = () => recordFiles(doc, profile, { slug: 'asd', repository: 'acme/payments-api' })

test('the record is three files under .stig', () => {
  expect(files().map((f) => f.path)).toEqual(['.stig/asd.cklb', '.stig/system-profile.md', '.stig/README.md'])
})

test('the checklist file opens again as the same checklist', () => {
  const back = parseChecklistFile(files()[0]!.content)
  expect(back.format).toBe('cklb')
  expect(back.items).toHaveLength(doc.items.length)
  expect(back.items.find((i) => i.groupId === doc.items[0]!.groupId)).toMatchObject({ status: 'open', findingDetails: doc.items[0]!.findingDetails })
})

test('the profile file says each answer in words, and which answers a person fixed', () => {
  const md = files()[1]!.content
  expect(md).toContain('An Express API behind a gateway.')
  expect(md).toContain('| Does it use SAML assertions? | Yes | Set by a reviewer |')
  expect(md).toContain('| Does it handle personal information? | No | From the last scan |')
  expect(md).toContain('| Does it parse XML? | Not known |')
})

test('the same checklist gives the same bytes, so an unchanged record makes no change request', () => {
  expect(files()).toEqual(files())
  expect(files().every((f) => f.content.endsWith('\n'))).toBe(true)
  expect(files().map((f) => f.content).join('')).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/) // no "generated at" time
})

test('the README says what the files are and that they are changed by request, not by hand', () => {
  const readme = files()[2]!.content
  expect(readme).toContain('acme/payments-api')
  expect(readme).toContain('asd.cklb')
  expect(readme).toMatch(/pull or merge request/)
})

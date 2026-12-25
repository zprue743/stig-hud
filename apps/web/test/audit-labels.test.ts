import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { AUDIT_LABEL } from '../app/utils/audit'

test('every action the server writes to the audit log has words for the reader', () => {
  const root = path.resolve(import.meta.dirname, '../server')
  const recorded = new Set<string>()
  for (const f of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((x) => x.endsWith('.ts'))) {
    const src = readFileSync(path.join(root, f), 'utf8')
    // The third argument of audit(db, actor, action, …); it may be a choice between two.
    for (const call of src.matchAll(/\baudit\((?:[^()]|\([^()]*\))*?\)/g)) for (const m of call[0].matchAll(/'([a-z_]+\.[a-z_]+|sign_in|sign_out)'/g)) recorded.add(m[1]!)
  }
  expect(recorded.size).toBeGreaterThan(40)
  expect([...recorded].filter((a) => !(a in AUDIT_LABEL))).toEqual([])
})

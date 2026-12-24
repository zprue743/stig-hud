import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { patchOf } from '../server/repos/fix-patch'

let dir = ''
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

/** A checkout holding the `before` side of each change. */
function checkout(files: Record<string, string>): string {
  dir = mkdtempSync(join(tmpdir(), 'astra-patch-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  return dir
}
const apply = (patch: string) => execFileSync('git', ['apply', '-'], { cwd: dir, input: patch })

test('the patch of a fix applies with git and leaves the drafted files', () => {
  const before = 'one\ntwo\nthree\nfour\nfive\n'
  checkout({ 'src/app/route.ts': before, 'old/gone.txt': 'bye\n' })
  apply(patchOf([
    { path: 'src/app/route.ts', before, after: 'one\nTWO\nthree\nfour\nfive\nsix\n' },
    { path: 'src/new/limit.ts', before: null, after: 'export const LIMIT = 64\n' },
    { path: 'old/gone.txt', before: 'bye\n', after: null },
  ]))
  expect(readFileSync(join(dir, 'src/app/route.ts'), 'utf8')).toBe('one\nTWO\nthree\nfour\nfive\nsix\n')
  expect(readFileSync(join(dir, 'src/new/limit.ts'), 'utf8')).toBe('export const LIMIT = 64\n')
  expect(existsSync(join(dir, 'old/gone.txt'))).toBe(false)
})

test('a file without a final newline keeps that', () => {
  checkout({ 'a.txt': 'x\ny' })
  apply(patchOf([{ path: 'a.txt', before: 'x\ny', after: 'x\nz' }]))
  expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('x\nz')
})

test('a change that alters no text adds nothing to the patch', () => {
  expect(patchOf([{ path: 'a.txt', before: 'same\n', after: 'same\n' }])).toBe('')
})

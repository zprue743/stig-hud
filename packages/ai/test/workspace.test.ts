import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { pack } from 'tar-stream'
import { afterEach, describe, expect, it } from 'vitest'
import { Workspace, WorkspaceError } from '../src/workspace'

type Entry = { name: string; content?: string | Buffer; type?: 'file' | 'symlink' | 'directory'; linkname?: string }
async function tarGz(entries: Entry[]): Promise<Uint8Array> {
  const p = pack()
  const chunks: Buffer[] = []
  p.on('data', (c) => { chunks.push(c as Buffer) })
  const done = new Promise<void>((resolve) => p.on('end', resolve))
  for (const e of entries) {
    if (e.type === 'symlink') p.entry({ name: e.name, type: 'symlink', linkname: e.linkname })
    else if (e.type === 'directory') p.entry({ name: e.name, type: 'directory' })
    else p.entry({ name: e.name }, e.content ?? '')
  }
  p.finalize()
  await done
  return gzipSync(Buffer.concat(chunks))
}

const TOP = 'acme-app-0a1b2c3/'
const opts = { exclude: ['.env*', '**/secrets/**', '*.pem'], maxFileBytes: 1000 }
const open: Workspace[] = []
async function make(entries: Entry[], o = opts) {
  const w = await Workspace.fromTarGz(await tarGz(entries), o)
  open.push(w)
  return w
}
afterEach(async () => { for (const w of open.splice(0)) await w.dispose() })
const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (e) {
    return e instanceof WorkspaceError ? e.code : `other: ${String(e)}`
  }
  return 'no error'
}

describe('Workspace.fromTarGz', () => {
  it('lists files without the archive\'s top directory', async () => {
    const w = await make([{ name: TOP, type: 'directory' }, { name: `${TOP}src/app.ts`, content: 'export const a = 1\n' }, { name: `${TOP}README.md`, content: '# App' }])
    expect(w.list()).toEqual([{ path: 'README.md', size: 5, readable: true }, { path: 'src/app.ts', size: 19, readable: true }])
    expect(w.read('src/app.ts')).toBe('export const a = 1\n')
    expect(w.list('src/**').map((f) => f.path)).toEqual(['src/app.ts'])
    expect(w.list('*.md').map((f) => f.path)).toEqual(['README.md'])
  })

  it('leaves out files that match an exclusion, wherever they are', async () => {
    const w = await make([
      { name: `${TOP}.env`, content: 'KEY=1' }, { name: `${TOP}api/.env.local`, content: 'KEY=2' },
      { name: `${TOP}deploy/secrets/db.txt`, content: 'pw' }, { name: `${TOP}certs/server.pem`, content: 'x' }, { name: `${TOP}ok.txt`, content: 'ok' },
    ])
    expect(w.list().map((f) => f.path)).toEqual(['ok.txt'])
    for (const p of ['.env', 'api/.env.local', 'deploy/secrets/db.txt', 'certs/server.pem']) expect(codeOf(() => w.read(p)), p).toBe('not_found')
  })

  it('does not extract links or entries that point outside', async () => {
    const w = await make([
      { name: `${TOP}link`, type: 'symlink', linkname: '/etc/passwd' },
      { name: `${TOP}../evil`, content: 'x' }, { name: '../evil2', content: 'x' }, { name: `${TOP}a/../../evil3`, content: 'x' },
      { name: `${TOP}fine.txt`, content: 'fine' },
    ])
    expect(w.list().map((f) => f.path)).toEqual(['fine.txt'])
    expect(codeOf(() => w.read('link'))).toBe('not_found')
  })

  it('refuses to read outside the workspace', async () => {
    const w = await make([{ name: `${TOP}a/b.txt`, content: 'b' }])
    for (const p of ['../x', '/etc/passwd', 'a/../../x', 'a\\..\\..\\x', '']) expect(codeOf(() => w.read(p)), p).toBe('outside')
    expect(w.read('a/../a/b.txt')).toBe('b')
  })

  it('lists large and binary files as unreadable', async () => {
    const w = await make([{ name: `${TOP}big.txt`, content: 'x'.repeat(1001) }, { name: `${TOP}logo.png`, content: Buffer.from([0x89, 0x50, 0x00, 0x01]) }, { name: `${TOP}ok.txt`, content: 'x'.repeat(1000) }])
    expect(w.list()).toEqual([{ path: 'big.txt', size: 1001, readable: false }, { path: 'logo.png', size: 4, readable: false }, { path: 'ok.txt', size: 1000, readable: true }])
    expect(codeOf(() => w.read('big.txt'))).toBe('unreadable')
    expect(codeOf(() => w.read('logo.png'))).toBe('unreadable')
  })

  it('keeps writes and removals in an overlay and reports them as changes', async () => {
    const w = await make([{ name: `${TOP}a.txt`, content: 'old' }, { name: `${TOP}b.txt`, content: 'gone soon' }])
    w.write('a.txt', 'new')
    w.write('src/added.ts', 'export {}')
    w.remove('b.txt')
    expect(w.read('a.txt')).toBe('new')
    expect(codeOf(() => w.read('b.txt'))).toBe('not_found')
    expect(w.list().map((f) => f.path)).toEqual(['a.txt', 'src/added.ts'])
    expect(w.changes()).toEqual([
      { path: 'a.txt', before: 'old', after: 'new' },
      { path: 'b.txt', before: 'gone soon', after: null },
      { path: 'src/added.ts', before: null, after: 'export {}' },
    ])
    w.write('a.txt', 'old')
    expect(w.changes().map((c) => c.path)).toEqual(['b.txt', 'src/added.ts'])
    expect(codeOf(() => w.write('../x', 'no'))).toBe('outside')
    expect(codeOf(() => w.write('.env', 'no'))).toBe('not_found')
  })

  it('removes its scratch directory when disposed', async () => {
    const w = await Workspace.fromTarGz(await tarGz([{ name: `${TOP}a.txt`, content: 'a' }]), opts)
    const dir = w.root
    expect(existsSync(dir)).toBe(true)
    await w.dispose()
    expect(existsSync(dir)).toBe(false)
  })

  it('rejects data that is not a gzipped tar archive', async () => {
    await expect(Workspace.fromTarGz(new Uint8Array([1, 2, 3]), opts)).rejects.toBeInstanceOf(WorkspaceError)
  })
})

describe('Workspace.fromDirectory', () => {
  it('reads a directory in place with the same rules, and never deletes it', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'astra-ws-test-'))
    try {
      mkdirSync(path.join(dir, 'src'))
      mkdirSync(path.join(dir, '.git'))
      writeFileSync(path.join(dir, 'src/a.ts'), 'a')
      writeFileSync(path.join(dir, '.env'), 'KEY=1')
      writeFileSync(path.join(dir, '.git/config'), 'x')
      symlinkSync('/etc/passwd', path.join(dir, 'link'))
      const w = await Workspace.fromDirectory(dir, opts)
      expect(w.list().map((f) => f.path)).toEqual(['src/a.ts'])
      expect(w.read('src/a.ts')).toBe('a')
      await w.dispose()
      expect(existsSync(path.join(dir, 'src/a.ts'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('archive limits', () => {
  it('an archive that unpacks to more than the total size limit is refused with a clear message', async () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({ name: `${TOP}f${i}.txt`, content: 'x'.repeat(900) }))
    await expect(Workspace.fromTarGz(await tarGz(entries), { ...opts, maxTotalBytes: 3000 })).rejects.toThrow(/too large/i)
  })
  it('an archive with more files than the limit is refused', async () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({ name: `${TOP}f${i}.txt`, content: 'x' }))
    await expect(Workspace.fromTarGz(await tarGz(entries), { ...opts, maxFiles: 5 })).rejects.toThrow(/too many files/i)
  })
  it('files over the per-file limit do not count toward the total, since they are not kept', async () => {
    const w = await Workspace.fromTarGz(await tarGz([{ name: `${TOP}big.txt`, content: 'x'.repeat(5000) }, { name: `${TOP}a.txt`, content: 'a' }]), { ...opts, maxTotalBytes: 2000 })
    expect(w.list('').length).toBeGreaterThan(0)
    w.dispose()
  })
})

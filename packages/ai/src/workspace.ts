import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import picomatch from 'picomatch'
import { extract } from 'tar-stream'
import type { SearchFile } from './search'

export interface FileEntry { path: string; size: number; readable: boolean }
export interface WorkspaceOptions {
  exclude: string[]; maxFileBytes: number
  /** The most bytes kept from one archive, and the most files. Beyond either the archive is refused, so one huge repository cannot exhaust memory. */
  maxTotalBytes?: number; maxFiles?: number
}
export const DEFAULT_MAX_TOTAL_BYTES = 400 * 1024 * 1024
export const DEFAULT_MAX_FILES = 100_000
export type WorkspaceErrorCode = 'not_found' | 'outside' | 'unreadable' | 'bad_archive' | 'too_large'

export class WorkspaceError extends Error {
  constructor(public code: WorkspaceErrorCode, message: string) {
    super(message)
    this.name = 'WorkspaceError'
  }
}

/** A glob with no slash matches a file name in any directory, so `.env*` covers `api/.env.local`. */
function matcher(globs: string[]): (p: string) => boolean {
  if (globs.length === 0) return () => false
  const tests = globs.map((g) => picomatch(g, { dot: true, basename: !g.includes('/') }))
  return (p) => tests.some((t) => t(p))
}

/** A relative path with forward slashes that stays inside the root, or null. */
function clean(input: string): string | null {
  if (!input || input.includes('\0') || input.includes('\\') || path.posix.isAbsolute(input) || /^[A-Za-z]:/.test(input)) return null
  const p = path.posix.normalize(input)
  if (p === '.' || p === '..' || p.startsWith('../') || p.endsWith('/')) return null
  return p
}

const looksBinary = (bytes: Uint8Array) => bytes.subarray(0, 8000).includes(0)
const ALWAYS_SKIPPED = new Set(['.git'])

/**
 * A read-only copy of a repository at one commit, with an in-memory overlay for proposed edits.
 * Nothing in it is ever executed, links are never followed, and no path can leave its root.
 */
export class Workspace {
  private overlay = new Map<string, string | null>()

  private constructor(readonly root: string, private files: Map<string, FileEntry>, private excluded: (p: string) => boolean, private owned: boolean) {}

  static async fromTarGz(data: Uint8Array, opts: WorkspaceOptions): Promise<Workspace> {
    const excluded = matcher(opts.exclude)
    const root = mkdtempSync(path.join(tmpdir(), 'astra-ws-'))
    const files = new Map<string, FileEntry>()
    const x = extract()
    // Code host archives wrap everything in one directory named after the commit; it is dropped.
    const pending: { name: string; bytes: Buffer }[] = []
    const maxTotal = opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES, maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES
    let kept = 0
    let tooBig: WorkspaceError | undefined
    x.on('entry', (header, stream, next) => {
      const chunks: Buffer[] = []
      let size = 0
      const keep = header.type === 'file'
      stream.on('data', (chunk) => {
        const c = chunk as Buffer
        size += c.length
        if (keep && size <= opts.maxFileBytes) chunks.push(c)
      })
      stream.on('end', () => {
        if (keep) pending.push({ name: header.name, bytes: size <= opts.maxFileBytes ? Buffer.concat(chunks) : Buffer.alloc(0) })
        if (keep) sizes.set(header.name, size)
        if (keep && size <= opts.maxFileBytes) kept += size
        if (pending.length > maxFiles) tooBig = new WorkspaceError('too_large', `The repository has too many files to scan (more than ${maxFiles.toLocaleString('en-US')}).`)
        else if (kept > maxTotal) tooBig = new WorkspaceError('too_large', `The repository is too large to scan: its text files come to more than ${Math.round(maxTotal / 1024 / 1024)} MB. Exclude generated or vendored directories in the scan settings.`)
        // Stopping the extraction here ends the read of the rest of the archive.
        next(tooBig)
      })
      stream.resume()
    })
    const sizes = new Map<string, number>()
    try {
      await pipeline(Readable.from([Buffer.from(data)]), createGunzip(), x)
    } catch (e) {
      rmSync(root, { recursive: true, force: true })
      if (tooBig) throw tooBig
      throw new WorkspaceError('bad_archive', `The archive could not be read: ${(e as Error).message}`)
    }
    // An entry that climbs out of its place is dropped rather than moved to where it would normalise to.
    const honest = pending.filter((f) => !f.name.split('/').includes('..'))
    const firsts = new Set(honest.map((f) => f.name.split('/')[0]))
    const top = firsts.size === 1 && honest.every((f) => f.name.includes('/')) ? `${[...firsts][0]}/` : null
    for (const f of honest) {
      const raw = top ? f.name.slice(top.length) : f.name
      const rel = clean(raw)
      if (!rel || excluded(rel)) continue
      const size = sizes.get(f.name) ?? 0
      const readable = size <= opts.maxFileBytes && !looksBinary(f.bytes)
      files.set(rel, { path: rel, size, readable })
      if (readable) {
        const target = path.join(root, rel)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, f.bytes)
      }
    }
    return new Workspace(root, files, excluded, true)
  }

  static async fromDirectory(dir: string, opts: WorkspaceOptions): Promise<Workspace> {
    const excluded = matcher(opts.exclude)
    const root = path.resolve(dir)
    const files = new Map<string, FileEntry>()
    const walk = (at: string) => {
      for (const entry of readdirSync(path.join(root, at), { withFileTypes: true })) {
        const rel = at ? `${at}/${entry.name}` : entry.name
        if (entry.isSymbolicLink() || ALWAYS_SKIPPED.has(entry.name)) continue
        if (entry.isDirectory()) {
          walk(rel)
          continue
        }
        if (!entry.isFile() || excluded(rel)) continue
        const size = statSync(path.join(root, rel)).size
        const readable = size <= opts.maxFileBytes && !looksBinary(readFileSync(path.join(root, rel)).subarray(0, 8000))
        files.set(rel, { path: rel, size, readable })
      }
    }
    walk('')
    return new Workspace(root, files, excluded, false)
  }

  private resolve(input: string): string {
    const p = clean(input)
    if (!p) throw new WorkspaceError('outside', `"${input}" is not a path inside the repository.`)
    return p
  }

  private base(p: string): string | null {
    const f = this.files.get(p)
    if (!f) return null
    if (!f.readable) throw new WorkspaceError('unreadable', `${p} is binary or larger than the size limit, so it is not read.`)
    return readFileSync(path.join(this.root, p), 'utf8')
  }

  /** Files in path order, with overlay edits applied. `glob` narrows the list. */
  list(glob?: string): FileEntry[] {
    const all = new Map(this.files)
    for (const [p, content] of this.overlay) {
      if (content === null) all.delete(p)
      else all.set(p, { path: p, size: Buffer.byteLength(content), readable: true })
    }
    const test = glob ? picomatch(glob, { dot: true, basename: !glob.includes('/') }) : () => true
    return [...all.values()].filter((f) => test(f.path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }

  read(input: string): string {
    const p = this.resolve(input)
    if (this.overlay.has(p)) {
      const content = this.overlay.get(p)
      if (content === null || content === undefined) throw new WorkspaceError('not_found', `${p} does not exist.`)
      return content
    }
    const content = this.base(p)
    if (content === null) throw new WorkspaceError('not_found', `${p} does not exist.`)
    return content
  }

  /** The readable files a search goes through, with overlay edits applied. */
  searchable(glob?: string): SearchFile[] {
    return this.list(glob).filter((f) => f.readable).map((f) => {
      const text = this.overlay.get(f.path)
      return typeof text === 'string' ? { path: f.path, text } : { path: f.path, at: path.join(this.root, f.path) }
    })
  }

  /** Records new content for a file. Nothing is written to disk. */
  write(input: string, content: string): void {
    const p = this.resolve(input)
    if (this.excluded(p)) throw new WorkspaceError('not_found', `${p} matches an exclusion and cannot be written.`)
    this.overlay.set(p, content)
  }

  remove(input: string): void {
    const p = this.resolve(input)
    if (!this.files.has(p) && !this.overlay.has(p)) throw new WorkspaceError('not_found', `${p} does not exist.`)
    this.overlay.set(p, null)
  }

  /** What the overlay changes, in path order. An edit that restores the original content is not a change. */
  changes(): { path: string; before: string | null; after: string | null }[] {
    const out: { path: string; before: string | null; after: string | null }[] = []
    for (const [p, after] of this.overlay) {
      const f = this.files.get(p)
      const before = f ? (f.readable ? readFileSync(path.join(this.root, p), 'utf8') : '') : null
      if (before === after) continue
      out.push({ path: p, before, after })
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : 1))
  }

  /** Removes the scratch copy. A directory given to `fromDirectory` is left alone. */
  async dispose(): Promise<void> {
    this.overlay.clear()
    if (this.owned) rmSync(this.root, { recursive: true, force: true })
  }
}

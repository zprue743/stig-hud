import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const SKIP = new Set(['node_modules', 'dist', '.git'])
const MAX_MATCHES = 80
const MAX_READ_LINES = 400

/** Read-only access to one directory. Every path is resolved inside it; anything else is refused. */
export class RepoTools {
  readonly root: string

  constructor(root: string) {
    this.root = path.resolve(root)
  }

  private resolve(rel: string): string | null {
    if (typeof rel !== 'string' || rel.includes('\0')) return null
    const full = path.resolve(this.root, rel)
    if (full !== this.root && !full.startsWith(this.root + path.sep)) return null
    return full
  }

  listFiles(): string[] {
    const out: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir).sort()) {
        if (SKIP.has(name)) continue
        const full = path.join(dir, name)
        const st = statSync(full)
        if (st.isDirectory()) walk(full)
        else if (st.isFile()) out.push(path.relative(this.root, full).split(path.sep).join('/'))
      }
    }
    walk(this.root)
    return out
  }

  /** Whole file text, or null when the path is outside the root or not a file. */
  readRaw(rel: string): string | null {
    const full = this.resolve(rel)
    if (!full) return null
    try {
      if (!statSync(full).isFile()) return null
      return readFileSync(full, 'utf8').replace(/\r\n/g, '\n')
    } catch {
      return null
    }
  }

  readFile(rel: string, startLine?: number, endLine?: number): string {
    const text = this.readRaw(rel)
    if (text === null) return `error: no such file: ${rel}`
    const lines = text.split('\n')
    const from = Math.max(1, startLine ?? 1)
    const to = Math.min(lines.length, endLine ?? lines.length, from + MAX_READ_LINES - 1)
    const body = lines
      .slice(from - 1, to)
      .map((l, i) => `${from + i}: ${l}`)
      .join('\n')
    return to < lines.length ? `${body}\n(file has ${lines.length} lines; showing ${from} to ${to})` : body
  }

  search(pattern: string): string {
    let re: RegExp
    try {
      re = new RegExp(pattern, 'i')
    } catch {
      return 'error: invalid regular expression'
    }
    const hits: string[] = []
    for (const file of this.listFiles()) {
      const text = this.readRaw(file)
      if (text === null) continue
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i]!)) {
          hits.push(`${file}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`)
          if (hits.length >= MAX_MATCHES) return hits.join('\n') + `\n(stopped at ${MAX_MATCHES} matches)`
        }
      }
    }
    return hits.length ? hits.join('\n') : 'no matches'
  }
}

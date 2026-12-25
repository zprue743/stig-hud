import { Worker } from 'node:worker_threads'

export interface SearchFile { path: string; /** Where the file is on disk, or its text when an edit has not been written there. */ at?: string; text?: string }
export interface SearchResult { matches: string[]; truncated: boolean; timedOut: boolean }
interface Options { limit: number; budgetMs: number; maxLineChars: number }

/** Very long lines (minified files) are cut before matching, so one line cannot use the whole budget. */
const MATCHED_CHARS = 5000

// Plain JavaScript in a string, so it runs the same from source and from the bundled server.
const SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const { readFileSync } = require('node:fs')
const { files, pattern, limit, maxLineChars, matchedChars } = workerData
const re = new RegExp(pattern, 'i')
let found = 0
search: for (const file of files) {
  let text
  try { text = file.text ?? readFileSync(file.at, 'utf8') } catch { continue }
  const lines = text.split('\\n')
  const matches = []
  for (let i = 0; i < lines.length; i++) {
    if (!re.test(lines[i].slice(0, matchedChars))) continue
    if (found >= limit) { parentPort.postMessage({ matches, truncated: true }); break search }
    found++
    matches.push(file.path + ':' + (i + 1) + ': ' + lines[i].trim().slice(0, maxLineChars))
  }
  if (matches.length) parentPort.postMessage({ matches })
}
parentPort.postMessage({ done: true })
`

/**
 * Searches files for a pattern in a thread of its own. The pattern comes from a model reading code
 * nobody vouches for, and one that backtracks badly can run for hours on a single line. Here it is
 * ended at the time limit and never holds up the server. What was found by then is returned.
 */
export function searchFiles(files: SearchFile[], pattern: string, o: Options): Promise<SearchResult> {
  return new Promise((resolve, reject) => {
    const out: SearchResult = { matches: [], truncated: false, timedOut: false }
    const worker = new Worker(SOURCE, { eval: true, workerData: { files, pattern, limit: o.limit, maxLineChars: o.maxLineChars, matchedChars: MATCHED_CHARS }, resourceLimits: { maxOldGenerationSizeMb: 256 } })
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => { clearTimeout(timer); void worker.terminate(); resolve(out) }
    worker.once('online', () => { timer = setTimeout(() => { out.timedOut = true; finish() }, o.budgetMs) })
    worker.on('message', (m: { matches?: string[]; truncated?: boolean; done?: boolean }) => {
      if (m.matches) out.matches.push(...m.matches)
      if (m.truncated) out.truncated = true
      if (m.done) finish()
    })
    worker.once('error', (e) => { clearTimeout(timer); reject(e) })
  })
}

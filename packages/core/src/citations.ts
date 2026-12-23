import type { Assessment, Citation } from './types'

export type CitationFailure = 'file_not_found' | 'bad_range' | 'quote_mismatch'
export type CitationCheck = { ok: true; corrected?: { startLine: number; endLine: number } } | { ok: false; reason: CitationFailure }

/** How far from the cited lines a repeated quote may be for the citation to be moved to it. */
const NEAR_LINES = 20

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Every place the quote occurs in the file, as line ranges, ignoring differences in whitespace. */
function occurrences(lines: string[], quote: string): { startLine: number; endLine: number }[] {
  // One string of the non-empty lines joined by single spaces, remembering where each line starts.
  let text = ''
  const spans: { line: number; from: number; to: number }[] = []
  lines.forEach((raw, i) => {
    const s = squash(raw)
    if (!s) return
    if (text) text += ' '
    spans.push({ line: i + 1, from: text.length, to: text.length + s.length })
    text += s
  })
  const out: { startLine: number; endLine: number }[] = []
  for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
    const end = at + quote.length
    const first = spans.find((s) => at < s.to)
    const last = [...spans].reverse().find((s) => end > s.from)
    if (first && last) out.push({ startLine: first.line, endLine: last.line })
  }
  return out
}

/**
 * Checks that a citation's quote is really in the file at the lines given.
 *
 * Models often quote real code with line numbers a little off, so when the quote is not in the
 * cited lines but is in the file exactly once, the citation passes with corrected lines. A quote
 * that occurs several times is only moved to the nearest occurrence, and only within 20 lines.
 */
export function verifyCitation(c: Citation, readFile: (path: string) => string | null): CitationCheck {
  const content = readFile(c.path)
  if (content === null) return { ok: false, reason: 'file_not_found' }
  if (!Number.isInteger(c.startLine) || !Number.isInteger(c.endLine) || c.startLine < 1 || c.endLine < c.startLine) return { ok: false, reason: 'bad_range' }
  const quote = squash(c.quote)
  if (!quote) return { ok: false, reason: 'quote_mismatch' }

  const lines = content.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const pastEnd = c.endLine > lines.length
  const found = occurrences(lines, quote)
  if (!pastEnd && found.some((o) => o.startLine >= c.startLine && o.endLine <= c.endLine)) return { ok: true }

  const distance = (o: { startLine: number; endLine: number }) => (o.endLine < c.startLine ? c.startLine - o.endLine : o.startLine > c.endLine ? o.startLine - c.endLine : 0)
  let moved = found.length === 1 ? found[0] : undefined
  if (found.length > 1) {
    const nearest = [...found].sort((a, b) => distance(a) - distance(b))[0]!
    if (distance(nearest) <= NEAR_LINES) moved = nearest
  }
  if (moved) return { ok: true, corrected: { startLine: moved.startLine, endLine: moved.endLine } }
  return { ok: false, reason: pastEnd ? 'bad_range' : 'quote_mismatch' }
}

/**
 * Removes the citations that do not hold and fixes the line numbers of those that were slightly
 * off. Open and Not a finding need evidence: with no citation left, the result becomes undetermined.
 */
export function verifyAssessment(a: Assessment, readFile: (path: string) => string | null): { assessment: Assessment; dropped: { citation: Citation; reason: CitationFailure }[] } {
  const kept: Citation[] = []
  const dropped: { citation: Citation; reason: CitationFailure }[] = []
  for (const citation of a.citations) {
    const check = verifyCitation(citation, readFile)
    if (!check.ok) dropped.push({ citation, reason: check.reason })
    else kept.push(check.corrected ? { ...citation, ...check.corrected } : citation)
  }
  const needsEvidence = a.status === 'open' || a.status === 'not_a_finding'
  return { assessment: { ...a, citations: kept, status: needsEvidence && kept.length === 0 ? 'undetermined' : a.status }, dropped }
}

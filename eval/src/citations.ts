import type { Citation } from './types.js'

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

export type CitationFailure = 'file_not_found' | 'bad_range' | 'quote_mismatch'

/** A citation holds when the file exists, the range is inside it, and the quote appears in those lines. */
export function verifyCitation(
  c: Citation,
  readFile: (path: string) => string | null,
): { ok: true } | { ok: false; reason: CitationFailure } {
  const text = readFile(c.path)
  if (text === null) return { ok: false, reason: 'file_not_found' }
  const lines = text.split('\n')
  if (!Number.isInteger(c.startLine) || !Number.isInteger(c.endLine)) return { ok: false, reason: 'bad_range' }
  if (c.startLine < 1 || c.endLine < c.startLine || c.endLine > lines.length) return { ok: false, reason: 'bad_range' }
  const quote = squash(c.quote)
  if (quote.length === 0) return { ok: false, reason: 'quote_mismatch' }
  const span = squash(lines.slice(c.startLine - 1, c.endLine).join('\n'))
  return span.includes(quote) ? { ok: true } : { ok: false, reason: 'quote_mismatch' }
}

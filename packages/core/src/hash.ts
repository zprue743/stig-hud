import { createHash } from 'node:crypto'
import type { ParsedRule } from './types'

/** Collapses every run of whitespace to one space and trims, so reflowed text compares equal. */
export function normalizeText(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/** Hex SHA-256 of the fields that make a rule's meaning. Used to tell whether a rule changed between releases. */
export function contentHash(r: Pick<ParsedRule, 'severity' | 'title' | 'discussion' | 'checkText' | 'fixText'>): string {
  const parts = [r.severity, r.title, r.discussion, r.checkText, r.fixText].map(normalizeText)
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

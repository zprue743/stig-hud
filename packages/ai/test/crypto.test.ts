import { describe, expect, it } from 'vitest'
import { open, seal, SealError } from '../src/crypto'

const SECRET = 'a-long-installation-secret-for-tests'

describe('seal and open', () => {
  it('returns the original text with the same secret', () => {
    expect(open(seal('sk-live-123', SECRET), SECRET)).toBe('sk-live-123')
    expect(open(seal('', SECRET), SECRET)).toBe('')
    expect(open(seal('clé ✓ 鍵', SECRET), SECRET)).toBe('clé ✓ 鍵')
  })

  it('seals the same text differently each time', () => {
    expect(seal('same', SECRET)).not.toBe(seal('same', SECRET))
  })

  it('does not contain the plain text', () => {
    expect(Buffer.from(seal('sk-live-123', SECRET), 'base64').toString('latin1')).not.toContain('sk-live-123')
  })

  it('throws SealError for the wrong secret', () => {
    expect(() => open(seal('x', SECRET), 'another-secret')).toThrow(SealError)
  })

  it('throws SealError when any byte is changed', () => {
    const bytes = Buffer.from(seal('sk-live-123', SECRET), 'base64')
    for (const at of [0, 16, 28, bytes.length - 1]) {
      const copy = Buffer.from(bytes)
      copy[at] = copy[at]! ^ 0x01
      expect(() => open(copy.toString('base64'), SECRET), `byte ${at}`).toThrow(SealError)
    }
  })

  it('throws SealError for text that was never sealed, and for an empty secret', () => {
    expect(() => open('not sealed', SECRET)).toThrow(SealError)
    expect(() => open('', SECRET)).toThrow(SealError)
    expect(() => seal('x', '')).toThrow(SealError)
  })
})

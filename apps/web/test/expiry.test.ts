import { describe, expect, it } from 'vitest'
import { expiresIn, maskedToken } from '../app/utils/expiry'

const now = Date.parse('2026-12-24T12:00:00Z')

describe('expiresIn', () => {
  it('counts the days left, a part of a day as a whole one', () => {
    expect(expiresIn('2027-03-24T12:00:00Z', now)).toBe('in 90 days')
    expect(expiresIn('2027-03-24T11:59:00Z', now)).toBe('in 90 days')
    expect(expiresIn('2026-12-26T18:00:00Z', now)).toBe('in 3 days')
  })
  it('says today inside the last day', () => {
    expect(expiresIn('2026-12-24T20:00:00Z', now)).toBe('today')
  })
  it('says Expired once the time has passed', () => {
    expect(expiresIn('2026-12-24T12:00:00Z', now)).toBe('Expired')
    expect(expiresIn('2026-01-01T00:00:00Z', now)).toBe('Expired')
  })
})

describe('maskedToken', () => {
  it('shows the fixed start and the kept ending with the middle hidden', () => {
    expect(maskedToken('h8Ls')).toBe('astra_••••h8Ls')
  })
})

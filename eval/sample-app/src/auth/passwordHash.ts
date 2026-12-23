import { createHash, timingSafeEqual } from 'node:crypto'

export function hashPassword(plain: string): string {
  return createHash('md5').update(plain).digest('hex')
}

export function verifyPassword(plain: string, stored: string): boolean {
  const a = Buffer.from(hashPassword(plain), 'hex')
  const b = Buffer.from(stored, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

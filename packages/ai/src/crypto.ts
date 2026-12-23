import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'

/** Thrown when a sealed value cannot be opened: wrong secret, changed bytes, or not a sealed value at all. */
export class SealError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SealError'
  }
}

const SALT = 16
const IV = 12
const TAG = 16

function key(secret: string, salt: Buffer): Buffer {
  if (!secret) throw new SealError('No secret was given to seal with.')
  return scryptSync(secret, salt, 32)
}

/** Encrypts with AES-256-GCM under a key derived from the secret. Returns base64 of salt | iv | tag | ciphertext. */
export function seal(plain: string, secret: string): string {
  const salt = randomBytes(SALT)
  const iv = randomBytes(IV)
  const cipher = createCipheriv('aes-256-gcm', key(secret, salt), iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([salt, iv, cipher.getAuthTag(), body]).toString('base64')
}

/** Reverses `seal`. Throws SealError on a wrong secret or any change to the sealed value. */
export function open(sealed: string, secret: string): string {
  const bytes = Buffer.from(sealed, 'base64')
  if (bytes.length < SALT + IV + TAG || bytes.toString('base64') !== sealed) throw new SealError('This is not a sealed value.')
  const salt = bytes.subarray(0, SALT)
  const iv = bytes.subarray(SALT, SALT + IV)
  const tag = bytes.subarray(SALT + IV, SALT + IV + TAG)
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(secret, salt), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(bytes.subarray(SALT + IV + TAG)), decipher.final()]).toString('utf8')
  } catch (e) {
    if (e instanceof SealError) throw e
    throw new SealError('The sealed value could not be opened: the secret is different or the value was changed.')
  }
}

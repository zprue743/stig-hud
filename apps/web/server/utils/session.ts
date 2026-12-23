import { randomBytes } from 'node:crypto'
import { useSession, type H3Event, type SessionConfig } from 'h3'
import { appSecret, baseUrl } from './config'

export interface SessionData {
  userId?: string
  csrf?: string
  /** Milliseconds since the epoch of the last request, for the idle timeout. */
  seenAt?: number
  /** Held between the redirect to the identity provider and its callback. */
  oauth?: { state: string; nonce?: string; verifier?: string; returnTo?: string }
}

export function sessionConfig(): SessionConfig {
  return {
    password: appSecret(),
    name: 'astra_session',
    // The hard cap. The idle timeout (settings) is checked on every request.
    maxAge: 60 * 60 * 12,
    cookie: { httpOnly: true, secure: baseUrl().startsWith('https://'), sameSite: 'lax', path: '/' },
  }
}

export const getSession = (event: H3Event) => useSession<SessionData>(event, sessionConfig())

export async function startSession(event: H3Event, userId: string, now = Date.now()): Promise<void> {
  const s = await getSession(event)
  await s.clear()
  await (await getSession(event)).update({ userId, csrf: randomBytes(24).toString('base64url'), seenAt: now })
}

export async function endSession(event: H3Event): Promise<void> {
  await (await getSession(event)).clear()
}

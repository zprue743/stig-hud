import { sendRedirect, type H3Event } from 'h3'
import type { SignInErrorCode } from '../../app/utils/sign-in'
import type { Db } from '../db/client'
import { definePublic } from './access'
import { SignInRefusedError } from './errors'

/** A sign-in that went wrong on the way to or from the identity provider. */
export class SignInFailedError extends Error {
  constructor(public readonly code: SignInErrorCode, detail = '') { super(detail || code); this.name = 'SignInFailedError' }
}

const TIMEOUT_MS = 15_000
/** A request to the identity provider. One that gets no answer fails the sign-in instead of leaving the browser waiting. */
export async function askProvider(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (e) {
    throw new SignInFailedError('unreachable', `${new URL(url).host}: ${e instanceof Error ? e.message : String(e)}`)
  }
}

/** The state of a callback: the provider's own refusal ends the sign-in. Starting again would send the browser round in circles. */
export function checkCallback(query: Record<string, unknown>): void {
  if (typeof query.error !== 'string') return
  const cancelled = query.error === 'access_denied' || query.error === 'login_required' || query.error === 'interaction_required'
  throw new SignInFailedError(cancelled ? 'cancelled' : 'rejected', `the provider answered "${query.error.slice(0, 80)}"`)
}

/** A sign-in address people visit in the browser. Whatever goes wrong, they land on the sign-in page with the reason. */
export function defineSignIn(handler: (event: H3Event, db: Db) => Promise<unknown>) {
  return definePublic(async (event, db) => {
    try {
      return await handler(event, db)
    } catch (e) {
      const code: SignInErrorCode | null = e instanceof SignInFailedError ? e.code : e instanceof SignInRefusedError ? e.reason : null
      if (!code) throw e
      if (e instanceof SignInFailedError) console.warn('[auth] a sign-in failed:', e.message)
      return sendRedirect(event, `/login?error=${code}`)
    }
  })
}

import { CodeHostError } from './types'

/** Shared request handling for code hosts: one place maps HTTP failures to CodeHostError codes. */
export interface HostResponse { status: number; headers: Headers; json<T>(): Promise<T>; bytes(): Promise<Uint8Array>; /** Drops the body unread. */ cancel(): Promise<void> }

export async function hostFetch(fetchImpl: typeof fetch, url: string, init: RequestInit, hostName: string): Promise<HostResponse> {
  let r: Response
  try {
    r = await fetchImpl(url, { ...init, signal: init.signal ?? AbortSignal.timeout(60_000) })
  } catch (e) {
    throw new CodeHostError('unreachable', `${hostName} could not be reached: ${(e as Error).message}`)
  }
  if (r.ok) return { status: r.status, headers: r.headers, json: <T>() => r.json() as Promise<T>, bytes: async () => new Uint8Array(await r.arrayBuffer()), cancel: async () => { await r.body?.cancel() } }
  let detail = ''
  try {
    const body = (await r.json()) as { message?: unknown; error?: unknown }
    detail = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : ''
  } catch { /* no JSON body */ }
  const say = (what: string) => `${hostName} ${what}${detail ? `: ${detail.slice(0, 200)}` : ''}`
  const limited = r.status === 429 || (r.status === 403 && (r.headers.get('x-ratelimit-remaining') === '0' || r.headers.has('retry-after')))
  if (limited) {
    const e = new CodeHostError('rate_limited', say('is limiting requests'))
    const wait = Number(r.headers.get('retry-after'))
    if (Number.isFinite(wait) && wait >= 0 && r.headers.has('retry-after')) e.retryAfterSeconds = wait
    throw e
  }
  if (r.status === 401) throw new CodeHostError('unauthorized', say('did not accept the credentials'))
  if (r.status === 403) throw new CodeHostError('forbidden', say('refused the request'))
  if (r.status === 404) throw new CodeHostError('not_found', say('could not find that'))
  throw new CodeHostError('unreachable', say(`answered ${r.status}`))
}

/** The repository path with each segment encoded, so a name cannot change the URL's shape. */
export const encodePath = (fullPath: string) => fullPath.split('/').map(encodeURIComponent).join('/')

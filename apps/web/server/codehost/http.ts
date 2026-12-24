import { CodeHostError } from './types'

/** Shared request handling for code hosts: one place maps HTTP failures to CodeHostError codes. */
export interface HostResponse { status: number; headers: Headers; json<T>(): Promise<T>; bytes(limit?: number): Promise<Uint8Array>; /** Drops the body unread. */ cancel(): Promise<void> }

/** The largest repository archive ASTRA will download. A compressed archive this size is far beyond what a scan can read. */
export const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024

/** Reads a body in pieces and stops as soon as it passes the limit, so an oversized download never sits in memory. */
async function readCapped(r: Response, limit: number, hostName: string): Promise<Uint8Array> {
  const tooLarge = () => new CodeHostError('too_large', `${hostName} sent a download that is too large for ASTRA to scan (over ${Math.round(limit / (1024 * 1024))} MB). Exclude large directories from the repository's scan settings, or scan a smaller repository.`)
  const announced = Number(r.headers.get('content-length'))
  if (Number.isFinite(announced) && announced > limit) {
    await r.body?.cancel()
    throw tooLarge()
  }
  if (!r.body) return new Uint8Array(await r.arrayBuffer())
  const reader = r.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel()
      throw tooLarge()
    }
    parts.push(value)
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.byteLength }
  return out
}

export async function hostFetch(fetchImpl: typeof fetch, url: string, init: RequestInit, hostName: string): Promise<HostResponse> {
  let r: Response
  try {
    r = await fetchImpl(url, { ...init, signal: init.signal ?? AbortSignal.timeout(60_000) })
  } catch (e) {
    throw new CodeHostError('unreachable', `${hostName} could not be reached: ${(e as Error).message}`)
  }
  if (r.ok) return { status: r.status, headers: r.headers, json: <T>() => r.json() as Promise<T>, bytes: (limit = MAX_ARCHIVE_BYTES) => readCapped(r, limit, hostName), cancel: async () => { await r.body?.cancel() } }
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

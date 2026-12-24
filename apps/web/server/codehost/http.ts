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

const CERTIFICATE = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS/
/** Plain words for the error codes Node and its HTTP client give when a connection fails. */
function wordsFor(code: string): string | null {
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'its name could not be looked up (DNS)'
  if (code === 'ECONNREFUSED') return 'the connection was refused'
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'the connection timed out'
  if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH') return 'there is no network route to it'
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE') return 'the connection was closed before an answer came'
  if (CERTIFICATE.test(code)) return 'its certificate is not trusted here; for a private certificate authority set NODE_EXTRA_CA_CERTS'
  return null
}

/**
 * Why a request never got an answer. Node's fetch says only "fetch failed" and keeps the reason in
 * `cause`, sometimes several deep or as a list of attempts. Only error codes are passed on, never
 * the error text, which can repeat an address or a header.
 */
export function whyUnreachable(e: unknown): string {
  if (e instanceof Error && e.name === 'TimeoutError') return 'it did not answer within 60 seconds'
  const codes: string[] = []
  const walk = (x: unknown, depth: number): void => {
    if (!x || typeof x !== 'object' || depth > 4) return
    const code = (x as { code?: unknown }).code
    if (typeof code === 'string' && /^[A-Z0-9_]{3,60}$/.test(code) && !codes.includes(code)) codes.push(code)
    for (const inner of (x as { errors?: unknown[] }).errors ?? []) walk(inner, depth + 1)
    walk((x as { cause?: unknown }).cause, depth + 1)
  }
  walk(e, 0)
  if (codes.length === 0) return 'the request failed before any answer, and the system gave no reason'
  const words = codes.map(wordsFor).find((w) => w !== null) ?? 'the request failed before any answer'
  return `${words} (${codes.join(', ')})`
}

/** Failures where no connection was made, so nothing reached the host and any request can be sent again. */
const NEVER_CONNECTED = new Set(['UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'])
/** Failures after the request went out. Only a request that changes nothing is sent again. */
const CUT_OFF = new Set(['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE'])
/** The waits before the second and third try. A network that drops for a moment is back within these. */
export const RETRY_WAITS_MS = [1000, 4000]

function codesOf(e: unknown, depth = 0): string[] {
  if (!e || typeof e !== 'object' || depth > 4) return []
  const code = (e as { code?: unknown }).code
  return [...(typeof code === 'string' ? [code] : []), ...((e as { errors?: unknown[] }).errors ?? []).flatMap((x) => codesOf(x, depth + 1)), ...codesOf((e as { cause?: unknown }).cause, depth + 1)]
}

export async function hostFetch(fetchImpl: typeof fetch, url: string, init: RequestInit, hostName: string, retry: { waits?: number[]; sleep?: (ms: number) => Promise<void> } = {}): Promise<HostResponse> {
  const waits = retry.waits ?? RETRY_WAITS_MS
  const sleep = retry.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  const readOnly = !init.method || init.method === 'GET' || init.method === 'HEAD'
  let r: Response | undefined
  for (let attempt = 0; !r; attempt++) {
    try {
      r = await fetchImpl(url, { ...init, signal: init.signal ?? AbortSignal.timeout(60_000) })
    } catch (e) {
      const codes = codesOf(e)
      const again = codes.length > 0 && codes.every((c) => NEVER_CONNECTED.has(c) || (readOnly && CUT_OFF.has(c)))
      if (!again || attempt >= waits.length || init.signal?.aborted) throw new CodeHostError('unreachable', `${hostName} could not be reached: ${whyUnreachable(e)}`)
      await sleep(waits[attempt]!)
    }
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

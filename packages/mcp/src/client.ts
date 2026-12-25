/** An answer from ASTRA that was not a success, with the server's own words. */
export class AstraApiError extends Error {
  constructor(public status: number, message: string, public data?: unknown) {
    super(message)
    this.name = 'AstraApiError'
  }
}

export interface AstraClientOptions {
  /** Where ASTRA is, such as `https://astra.example.org`. */
  url: string
  /** A personal API token made in ASTRA under "API tokens". */
  token: string
  fetch?: typeof fetch
  /** How long to wait for an answer. Checking citations reads files from the code host, so this is generous. */
  timeoutMs?: number
}

/** Node's fetch says only "fetch failed" and keeps the reason in `cause`. */
function why(e: unknown): string {
  const cause = e instanceof Error ? (e.cause as { code?: unknown; message?: unknown } | undefined) : undefined
  return String(cause?.code ?? cause?.message ?? (e instanceof Error ? e.message : 'the request failed'))
}

export type Query = Record<string, string | undefined>

/** Calls one ASTRA instance as the owner of a personal API token. */
export class AstraClient {
  private base: string
  private token: string
  private fetcher: typeof fetch
  private timeoutMs: number

  constructor(options: AstraClientOptions) {
    this.base = options.url.replace(/\/+$/, '')
    this.token = options.token
    this.fetcher = options.fetch ?? fetch
    this.timeoutMs = options.timeoutMs ?? 120_000
  }

  /** The address of a page in ASTRA, for the person to open. */
  link(path: string): string {
    return `${this.base}${path}`
  }

  get<T>(path: string, query: Query = {}): Promise<T> {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, v)
    const qs = params.toString()
    return this.call<T>(`${path}${qs ? `?${qs}` : ''}`, { method: 'GET' })
  }

  post<T>(path: string, body: unknown): Promise<T> {
    return this.call<T>(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  }

  private async call<T>(path: string, init: RequestInit): Promise<T> {
    let res: Response
    let text: string
    try {
      res = await this.fetcher(`${this.base}${path}`, { ...init, signal: AbortSignal.timeout(this.timeoutMs), headers: { ...init.headers, accept: 'application/json', authorization: `Bearer ${this.token}` } })
      text = await res.text()
    } catch (e) {
      if (e instanceof Error && e.name === 'TimeoutError') throw new AstraApiError(0, `ASTRA at ${this.base} did not answer within ${Math.round(this.timeoutMs / 1000)} seconds. What you sent may still have been recorded, so look before sending it again.`)
      throw new AstraApiError(0, `ASTRA could not be reached at ${this.base}: ${why(e)}. Check ASTRA_URL and that ASTRA is running.`)
    }
    let parsed: unknown
    try { parsed = text ? JSON.parse(text) : null } catch { /* not JSON */ }
    if (res.ok) {
      if (parsed === undefined) throw new AstraApiError(0, `${this.base} answered with a web page, not with ASTRA's data. ASTRA_URL may point at something else, or a sign-in page or proxy stands in front of ASTRA and does not let the API token through.`)
      return parsed as T
    }
    const body = (parsed ?? {}) as { statusMessage?: string; message?: string; data?: unknown }
    if (res.status === 401) throw new AstraApiError(401, 'ASTRA did not accept the API token. It may be mistyped, revoked or expired. Make a new one in ASTRA under "API tokens".')
    throw new AstraApiError(res.status, body.statusMessage || body.message || `ASTRA answered ${res.status}.`, body.data)
  }
}

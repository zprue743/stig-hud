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
}

export type Query = Record<string, string | undefined>

/** Calls one ASTRA instance as the owner of a personal API token. */
export class AstraClient {
  private base: string
  private token: string
  private fetcher: typeof fetch

  constructor(options: AstraClientOptions) {
    this.base = options.url.replace(/\/+$/, '')
    this.token = options.token
    this.fetcher = options.fetch ?? fetch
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
    try {
      res = await this.fetcher(`${this.base}${path}`, { ...init, headers: { ...init.headers, accept: 'application/json', authorization: `Bearer ${this.token}` } })
    } catch (e) {
      throw new AstraApiError(0, `ASTRA could not be reached at ${this.base}: ${e instanceof Error ? e.message : 'the request failed'}.`)
    }
    const text = await res.text()
    let parsed: unknown = null
    try { parsed = text ? JSON.parse(text) : null } catch { /* not JSON */ }
    if (res.ok) return parsed as T
    const body = (parsed ?? {}) as { statusMessage?: string; message?: string; data?: unknown }
    if (res.status === 401) throw new AstraApiError(401, 'ASTRA did not accept the API token. It may be mistyped, revoked or expired. Make a new one in ASTRA under "API tokens".')
    throw new AstraApiError(res.status, body.statusMessage || body.message || `ASTRA answered ${res.status}.`, body.data)
  }
}

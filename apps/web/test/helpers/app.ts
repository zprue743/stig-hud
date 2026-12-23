/* eslint-disable @typescript-eslint/no-explicit-any -- replies are read loosely in tests; each test asserts the shape it needs */
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import type { Role } from '@astra/core'
import { createApp, createRouter, defineEventHandler, toWebHandler, type EventHandler, type RouterMethod } from 'h3'
import type { Db } from '../../server/db/client'
import { accessGrants, users } from '../../server/db/schema'
import { TEST_DATABASE_URL } from './db'

process.env.DATABASE_URL = TEST_DATABASE_URL
process.env.ASTRA_SECRET ??= 'test-secret-test-secret-test-secret-0123456789'
process.env.NUXT_PUBLIC_BASE_URL ??= 'http://localhost:3000'

const serverDir = path.join(import.meta.dirname, '../../server')
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete'])

export interface RouteFile { file: string; method: RouterMethod; route: string }

/** Every route file under server/api and server/routes, with the method and path Nitro gives it. */
export function routeFiles(): RouteFile[] {
  const out: RouteFile[] = []
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) { walk(full, `${prefix}/${name}`); continue }
      if (!name.endsWith('.ts')) continue
      const parts = name.slice(0, -3).split('.')
      const method = METHODS.has(parts.at(-1)!) ? (parts.pop() as RouterMethod) : 'get'
      const base = parts.join('.')
      const route = `${prefix}${base === 'index' ? '' : `/${base}`}`.replace(/\[\.\.\.(\w+)\]/g, '**:$1').replace(/\[(\w+)\]/g, ':$1') || '/'
      out.push({ file: full, method, route })
    }
  }
  walk(path.join(serverDir, 'api'), '/api')
  walk(path.join(serverDir, 'routes'), '')
  return out
}

export interface Reply<T = any> { status: number; body: T; headers: Headers; text: string }
export interface Client {
  userId: string
  get<T = any>(url: string, headers?: Record<string, string>): Promise<Reply<T>>
  send<T = any>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<Reply<T>>
  /** Like send, with no CSRF header. */
  sendWithoutCsrf<T = any>(method: string, url: string, body?: unknown): Promise<Reply<T>>
  upload<T = any>(url: string, form: FormData): Promise<Reply<T>>
  /** The raw response, for a stream that never ends. */
  open(url: string, headers?: Record<string, string>): Promise<Response>
}

let handler: ((req: Request) => Promise<Response>) | undefined

/** The whole API as one fetch-style handler, built from the route files the way Nitro would. */
export async function testApp(): Promise<(req: Request) => Promise<Response>> {
  if (handler) return handler
  const app = createApp()
  const router = createRouter()
  for (const r of routeFiles()) {
    const mod = (await import(r.file)) as { default: EventHandler }
    router[r.method as 'get'](r.route, mod.default)
  }
  app.use(router)
  handler = toWebHandler(app)
  return handler
}

async function call(method: string, url: string, init: { body?: unknown; headers?: Record<string, string>; form?: FormData } = {}): Promise<Reply> {
  const h = await testApp()
  const headers = new Headers(init.headers)
  let body: BodyInit | undefined
  if (init.form) body = init.form
  else if (init.body !== undefined) { body = JSON.stringify(init.body); headers.set('content-type', 'application/json') }
  const res = await h(new Request(`http://localhost${url}`, { method, headers, body, redirect: 'manual' }))
  const text = await res.text()
  let parsed: unknown = text
  try { parsed = text ? JSON.parse(text) : null } catch { /* not JSON */ }
  return { status: res.status, body: parsed, headers: res.headers, text }
}

/** A caller with no session. */
export const anonymous = {
  get: (url: string, headers?: Record<string, string>) => call('GET', url, { headers }),
  send: (method: string, url: string, body?: unknown, headers?: Record<string, string>) => call(method, url, { body, headers }),
}

/** Seals a real session cookie for a user, the same way sign-in does. */
export async function sessionFor(userId: string, seenAt = Date.now()): Promise<{ cookie: string; csrf: string }> {
  const { appSession, startSession } = await import('../../server/utils/session')
  const app = createApp()
  app.use(defineEventHandler(async (event) => {
    await startSession(event, userId, seenAt)
    return { csrf: (await appSession(event)).data.csrf }
  }))
  const res = await toWebHandler(app)(new Request('http://localhost/'))
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).filter((c) => !c.endsWith('=')).at(-1)!
  return { cookie, csrf: ((await res.json()) as { csrf: string }).csrf }
}

export function clientFor(userId: string, s: { cookie: string; csrf: string }): Client {
  const base = { cookie: s.cookie }
  return {
    userId,
    get: (url, headers) => call('GET', url, { headers: { ...base, ...headers } }),
    send: (method, url, body, headers) => call(method, url, { body, headers: { ...base, 'x-csrf-token': s.csrf, ...headers } }),
    sendWithoutCsrf: (method, url, body) => call(method, url, { body, headers: base }),
    upload: (url, form) => call('POST', url, { form, headers: { ...base, 'x-csrf-token': s.csrf } }),
    open: async (url, headers) => (await testApp())(new Request(`http://localhost${url}`, { headers: { ...base, ...headers } })),
  }
}

let n = 0
/** Creates a person with the given access and returns a signed-in client for them. */
export async function signInAs(db: Db, who: { admin?: boolean; teams?: Record<string, Role>; allTeams?: Role; login?: string; seenAt?: number } = {}): Promise<Client> {
  const login = who.login ?? `person${++n}`
  const [u] = await db.insert(users).values({ subject: `test:${login}`, login, name: login, isAdmin: who.admin ?? false }).returning({ id: users.id })
  const grants = Object.entries(who.teams ?? {}).map(([teamId, role]) => ({ userId: u!.id, teamId, role }))
  if (who.allTeams) grants.push({ userId: u!.id, teamId: null as unknown as string, role: who.allTeams })
  if (grants.length) await db.insert(accessGrants).values(grants)
  return clientFor(u!.id, await sessionFor(u!.id, who.seenAt))
}

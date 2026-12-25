import { randomBytes } from 'node:crypto'
import { sql } from 'drizzle-orm'
import pg from 'pg'
import type { Db } from '../db/client'

/**
 * Live events (spec section 15). A writer publishes with Postgres NOTIFY, inside its transaction
 * when it has one, so an event is delivered only if the change commits. Each server process keeps
 * one LISTEN connection and fans events out to the open event streams.
 *
 * `teamId` says who may receive the event: the members of that team, or everyone signed in when null.
 * It is used for delivery and is not sent to the browser.
 */
export type LiveEvent = { teamId: string | null } & (
  | { type: 'item.changed'; checklistId: string; groupId: string; version: number }
  /** Many items changed at once (an import, an upgrade), or a checklist was created or archived. */
  | { type: 'checklist.changed'; checklistId: string; repositoryId: string }
  | { type: 'repository.changed'; repositoryId: string }
  | { type: 'proposal.changed'; checklistId: string; groupId: string }
  | { type: 'scan.progress' | 'scan.finished'; scanId: string; checklistId: string }
  | { type: 'fix.changed'; fixId: string; repositoryId: string }
  | { type: 'catalog.changed'; slug: string }
  | { type: 'settings.changed'; area: 'banner' | 'providers' | 'roles' | 'review' }
)
export type LiveEventType = LiveEvent['type']
export type BusListener = (event: LiveEvent | { type: 'resync' }, id: number) => void

const CHANNEL = 'astra_live'
const RING_SIZE = 500
const RETRY_FIRST_MS = 1000
const RETRY_MOST_MS = 15_000
/** Each process numbers its own events, so an ID says which process it came from. */
const EPOCH = randomBytes(6).toString('hex')
type Executor = Pick<Db, 'execute'>

/** Announces a change. Call inside the writing transaction (pass the transaction) or right after it. */
export async function publish(db: Executor, event: LiveEvent): Promise<void> {
  await db.execute(sql`select pg_notify(${CHANNEL}, ${JSON.stringify(event)})`)
}

const listeners = new Set<BusListener>()
let ring: { id: number; event: LiveEvent }[] = []
let nextId = 1
let client: pg.Client | undefined
let starting: Promise<void> | undefined
let stopped = false
let retry: ReturnType<typeof setTimeout> | undefined

function deliver(payload: string) {
  let event: LiveEvent
  try {
    event = JSON.parse(payload) as LiveEvent
  } catch {
    return
  }
  const id = nextId++
  ring.push({ id, event })
  if (ring.length > RING_SIZE) ring = ring.slice(-RING_SIZE)
  for (const l of listeners) l(event, id)
}

async function connect(url: string): Promise<void> {
  const c = new pg.Client({ connectionString: url })
  c.on('notification', (n) => { if (n.channel === CHANNEL && n.payload) deliver(n.payload) })
  const lost = () => {
    if (stopped || client !== c) return
    client = undefined
    console.warn('[live] the connection for live updates was lost, connecting again')
    reconnect(url, RETRY_FIRST_MS)
  }
  c.on('error', lost)
  c.on('end', lost)
  try {
    await c.connect()
    await c.query(`listen ${CHANNEL}`)
  } catch (e) {
    await c.end().catch(() => {})
    throw e
  }
  if (stopped) return void await c.end().catch(() => {})
  client = c
}

/** Tries until the connection is back, waiting longer each time, up to a limit. */
function reconnect(url: string, wait: number): void {
  if (stopped) return
  retry = setTimeout(() => {
    connect(url).then(() => {
      if (stopped) return
      console.info('[live] the connection for live updates is back')
      // Events may have been missed while disconnected, so everyone reloads.
      resetRing(nextId + 1)
      for (const l of listeners) l({ type: 'resync' }, nextId - 1)
    }, () => reconnect(url, Math.min(wait * 2, RETRY_MOST_MS)))
  }, wait)
}

/** Opens this process's LISTEN connection. Safe to call again, also after a first attempt that failed. */
export function startBus(url: string = process.env.DATABASE_URL ?? ''): Promise<void> {
  stopped = false
  starting ??= connect(url).catch((e: unknown) => { starting = undefined; throw e })
  return starting
}

export async function stopBus(): Promise<void> {
  stopped = true
  clearTimeout(retry)
  const c = client
  client = undefined
  starting = undefined
  listeners.clear()
  await c?.end().catch(() => {})
}

export function subscribe(listener: BusListener): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Forgets remembered events and continues numbering from `next`. Used after a lost connection, and by tests. */
export function resetRing(next: number): void {
  ring = []
  nextId = next
}

/** The ID of an event as a browser sees it. */
export const eventId = (n: number): string => `${EPOCH}-${n}`
/** Where the event stream stands now: what a page drawn at this moment has already seen. Null while not listening. */
export const livePosition = (): string | null => (client ? eventId(nextId - 1) : null)

/** The remembered events after `lastId`, or `resync` when that point is no longer (or was never) in this process's memory. */
export function eventsAfter(lastId: string): { id: number; event: LiveEvent }[] | 'resync' {
  const [epoch, n] = lastId.split('-')
  const last = /^\d+$/.test(n ?? '') ? Number(n) : -1
  if (epoch !== EPOCH || last < 0) return 'resync'
  if (last === nextId - 1) return []
  const oldest = ring[0]?.id
  if (oldest === undefined || last < oldest - 1 || last >= nextId) return 'resync'
  return ring.filter((r) => r.id > last)
}

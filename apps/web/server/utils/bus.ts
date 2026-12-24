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
    // Events may have been missed while disconnected, so everyone reloads once the connection is back.
    retry = setTimeout(() => {
      void connect(url).then(() => { resetRing(nextId + 1); for (const l of listeners) l({ type: 'resync' }, nextId - 1) }).catch(() => lost())
    }, 2000)
  }
  c.on('error', lost)
  c.on('end', lost)
  await c.connect()
  await c.query(`listen ${CHANNEL}`)
  client = c
}

/** Opens this process's LISTEN connection. Safe to call again. */
export function startBus(url: string = process.env.DATABASE_URL ?? ''): Promise<void> {
  stopped = false
  starting ??= connect(url)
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

/** The remembered events after `lastId`, or `resync` when that point is no longer (or was never) in memory. */
export function eventsAfter(lastId: number): { id: number; event: LiveEvent }[] | 'resync' {
  if (lastId === nextId - 1) return []
  const oldest = ring[0]?.id
  if (oldest === undefined || lastId < oldest - 1 || lastId >= nextId) return 'resync'
  return ring.filter((r) => r.id > lastId)
}

/**
 * Archive downloads are rate limited by some hosts (a few per minute), so each connection sends
 * them through a queue: at most `perMinute` starts in any 60 seconds, and two requests for the
 * same key share one download.
 */
export interface ArchiveQueue { run<T>(key: string, fn: () => Promise<T>): Promise<T> }
export interface QueueClock { now(): number; sleep(ms: number): Promise<void> }
const realClock: QueueClock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }

export function createArchiveQueue(perMinute: number, clock: QueueClock = realClock): ArchiveQueue {
  const starts: number[] = []
  const inFlight = new Map<string, Promise<unknown>>()
  let turn: Promise<void> = Promise.resolve()

  /** Resolves when this caller may start; callers are admitted in order. */
  function admit(): Promise<void> {
    const mine = turn.then(async () => {
      for (;;) {
        const cutoff = clock.now() - 60_000
        while (starts.length && starts[0]! <= cutoff) starts.shift()
        if (starts.length < perMinute) break
        await clock.sleep(starts[0]! + 60_000 - clock.now())
      }
      starts.push(clock.now())
    })
    turn = mine.catch(() => undefined)
    return mine
  }

  return {
    run<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const existing = inFlight.get(key)
      if (existing) return existing as Promise<T>
      const p = admit().then(fn).finally(() => inFlight.delete(key))
      inFlight.set(key, p)
      return p
    },
  }
}

const queues = new Map<string, ArchiveQueue>()
/** The queue for one connection, shared by every host object made for it. */
export function archiveQueueFor(connectionKey: string, perMinute: number): ArchiveQueue {
  let q = queues.get(connectionKey)
  if (!q) queues.set(connectionKey, (q = createArchiveQueue(perMinute)))
  return q
}

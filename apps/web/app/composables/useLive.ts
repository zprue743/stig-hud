/**
 * Live updates (spec section 15): one event stream per tab, shared by every component that listens.
 * A handler gets each event of the types it asked for, and `{ type: 'resync' }` whenever events may
 * have been missed (a reconnect, a long time hidden), at which point it should reload what it shows.
 */
export type LiveMessage =
  | { type: 'item.changed'; checklistId: string; groupId: string; version: number }
  | { type: 'checklist.changed'; checklistId: string; repositoryId: string }
  | { type: 'repository.changed'; repositoryId: string }
  | { type: 'proposal.changed'; checklistId: string; groupId: string }
  | { type: 'scan.progress' | 'scan.finished'; scanId: string; checklistId: string }
  | { type: 'fix.changed'; fixId: string; repositoryId: string }
  | { type: 'catalog.changed'; slug: string }
  | { type: 'settings.changed'; area: 'banner' | 'providers' | 'roles' | 'review' }
  | { type: 'resync' }
type LiveType = Exclude<LiveMessage['type'], 'resync'>
interface Handler { types: Set<string>; onEvent: (e: LiveMessage) => void }

const HIDDEN_CLOSE_MS = 5 * 60_000
const handlers = new Set<Handler>()
const connected = ref(false)
let source: EventSource | null = null
/** What the page already shows, as a position in the event stream. Empty when that is not known. */
let seen = ''
let hiddenTimer: ReturnType<typeof setTimeout> | undefined
let watching = false

const resyncAll = () => { for (const h of handlers) h.onEvent({ type: 'resync' }) }

function open() {
  if (source || handlers.size === 0) return
  // The server first sends whatever happened after `seen`: a page is drawn before its stream is open.
  const from = seen
  const s = new EventSource(from ? `/api/events?lastEventId=${encodeURIComponent(from)}` : '/api/events')
  let opened = false
  source = s
  s.onopen = () => {
    connected.value = true
    // After a drop the server replays what it still remembers; reloading as well covers anything older.
    if (opened || !from) resyncAll()
    opened = true
    // A stream opened later, after this one was closed, has no known position.
    seen = ''
  }
  s.onmessage = (m) => {
    let e: LiveMessage
    try { e = JSON.parse(m.data as string) as LiveMessage } catch { return }
    for (const h of handlers) if (h.types.has(e.type)) h.onEvent(e)
  }
  s.addEventListener('resync', resyncAll)
  s.onerror = () => {
    connected.value = false
    // The browser retries network failures itself. A closed stream means the server refused: the session or access is gone.
    if (s.readyState === EventSource.CLOSED && source === s) {
      source = null
      reloadNuxtApp({ ttl: 10_000 })
    }
  }
}
function close() {
  source?.close()
  source = null
  connected.value = false
}
function onVisibility() {
  clearTimeout(hiddenTimer)
  if (document.hidden) hiddenTimer = setTimeout(close, HIDDEN_CLOSE_MS)
  else if (!source) open()
}

export function useLive(types: LiveType[], onEvent: (e: LiveMessage) => void): { connected: Ref<boolean> } {
  const handler: Handler = { types: new Set(types), onEvent }
  const { boot } = useSession()
  onMounted(() => {
    handlers.add(handler)
    if (!watching) {
      watching = true
      seen = boot.value?.live ?? ''
      document.addEventListener('visibilitychange', onVisibility)
    }
    open()
  })
  onUnmounted(() => {
    handlers.delete(handler)
    if (handlers.size === 0) close()
  })
  return { connected }
}

/** Runs `fn` once after a burst of calls, so many events cause one reload. */
export function useBatched(fn: () => unknown, ms = 150): () => void {
  let t: ReturnType<typeof setTimeout> | undefined
  onUnmounted(() => clearTimeout(t))
  return () => { clearTimeout(t); t = setTimeout(() => { void fn() }, ms) }
}

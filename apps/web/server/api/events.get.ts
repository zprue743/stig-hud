import { getQuery, getRequestHeader, setResponseHeaders } from 'h3'
import { definePolicy } from '../utils/access'
import { loadAccess } from '../utils/auth'
import { eventsAfter, startBus, subscribe, type LiveEvent } from '../utils/bus'

const HEARTBEAT_MS = 20_000

/**
 * The live event stream (server-sent events). One per browser tab. A person receives events for
 * their own teams and installation-wide ones. When roles change, the stream checks the person's
 * access again and closes if they have none left.
 */
export default definePolicy('signed_in', async (event, ctx) => {
  await startBus()
  const given = getRequestHeader(event, 'last-event-id') ?? String(getQuery(event).lastEventId ?? '')
  const lastId = /^\d+$/.test(given) ? Number(given) : null
  setResponseHeaders(event, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'x-accel-buffering': 'no',
  })

  const encoder = new TextEncoder()
  let access = ctx.access
  let cleanup = () => {}
  const mine = (e: LiveEvent) => e.teamId === null || access.isAdmin || e.teamId in access.teams

  return new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true
      const write = (text: string) => { if (open) controller.enqueue(encoder.encode(text)) }
      const send = (e: LiveEvent, id: number) => {
        const { teamId: _teamId, ...body } = e
        write(`id: ${id}\ndata: ${JSON.stringify(body)}\n\n`)
      }
      const resync = (id: number) => write(`id: ${id}\nevent: resync\ndata: {}\n\n`)
      const close = () => {
        if (!open) return
        open = false
        cleanup()
        try { controller.close() } catch { /* already closed */ }
      }

      const unsubscribe = subscribe((e, id) => {
        if (e.type === 'resync') return resync(id)
        if (e.type === 'settings.changed' && e.area === 'roles') {
          // Access may have changed: look again before sending anything more.
          void loadAccess(ctx.db, ctx.user.id).then((now) => {
            if (!now || (!now.access.isAdmin && Object.keys(now.access.teams).length === 0)) return close()
            access = now.access
            send(e, id)
          }).catch(close)
          return
        }
        if (mine(e)) send(e, id)
      })
      const beat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS)
      cleanup = () => { unsubscribe(); clearInterval(beat) }

      write('retry: 3000\n: connected\n\n')
      if (lastId !== null) {
        const missed = eventsAfter(lastId)
        if (missed === 'resync') resync(0)
        else for (const m of missed) if (mine(m.event)) send(m.event, m.id)
      }
    },
    cancel() {
      cleanup()
    },
  })
})

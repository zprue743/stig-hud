/**
 * Date and time for display. The server does not know the reader's time zone, so it renders UTC and
 * the browser replaces it once mounted; rendering local time on both sides would not match.
 */
export function useWhen() {
  const mounted = ref(false)
  onMounted(() => { mounted.value = true })
  const when = (d: string | null | undefined) => (!d ? '' : mounted.value ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : `${d.slice(0, 10)} ${d.slice(11, 16)} UTC`)
  const clock = (d: string | null | undefined) => (!d ? '' : mounted.value ? new Date(d).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : d.slice(11, 19))
  return { when, clock, mounted }
}

import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

const now = ref(0)
let users = 0
let timer: ReturnType<typeof setInterval> | undefined

/**
 * The time, moving once a second while something on the page shows a running clock. One timer serves them all.
 * It is 0 until the page has mounted: the server's clock and the browser's would not agree on what to draw.
 */
export function useNow(): Readonly<Ref<number>> {
  onMounted(() => {
    now.value = Date.now()
    // eslint-disable-next-line no-restricted-globals -- A local clock. It asks the server for nothing.
    if (users++ === 0) timer = setInterval(() => { now.value = Date.now() }, 1000)
  })
  onBeforeUnmount(() => { if (--users === 0) clearInterval(timer) })
  return now
}

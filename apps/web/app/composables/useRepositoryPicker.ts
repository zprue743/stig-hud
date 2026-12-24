import { computed, onScopeDispose, ref, watch } from 'vue'

export interface Remote { externalId: string; fullPath: string; defaultBranch: string; private: boolean; connected: boolean }
export interface RemoteList { repositories: Remote[]; /** The connection reaches more than the list holds. */ truncated: boolean }

const PAUSE_MS = 300

/**
 * The repositories a connection can reach, narrowed as the reader types. The whole list is read once when the
 * picker opens and filtered here, so typing asks the code host for nothing. Only when that list was cut short,
 * and the host can search for itself, does a pause in typing send one request for matches beyond it.
 */
export function useRepositoryPicker(read: (hostId: string, query?: string) => Promise<RemoteList>, describe: (e: unknown) => string) {
  const hostId = ref('')
  const search = ref('')
  const listed = ref<Remote[]>([])
  const found = ref<Remote[]>([])
  const truncated = ref(false)
  const loading = ref(false)
  const error = ref('')
  let searchable = false
  let timer: ReturnType<typeof setTimeout> | undefined
  // An answer counts only if nothing newer was asked since: hosts may answer out of order.
  let latest = 0

  const query = computed(() => search.value.trim())
  const matches = computed(() => {
    const q = query.value.toLowerCase()
    const here = q ? listed.value.filter((r) => r.fullPath.toLowerCase().includes(q)) : listed.value
    const seen = new Set(here.map((r) => r.externalId))
    return [...here, ...found.value.filter((r) => !seen.has(r.externalId))]
  })

  async function ask(q: string | undefined, use: (list: RemoteList) => void) {
    const mine = ++latest
    loading.value = true
    error.value = ''
    try {
      const list = await read(hostId.value, q)
      if (mine === latest) use(list)
    } catch (e) {
      if (mine === latest) error.value = describe(e)
    } finally {
      if (mine === latest) loading.value = false
    }
  }

  function reset() {
    clearTimeout(timer)
    latest++
    loading.value = false
    error.value = ''
    found.value = []
  }

  function close() {
    reset()
    hostId.value = ''
    search.value = ''
    listed.value = []
    truncated.value = false
  }

  async function open(id: string, hostCanSearch: boolean) {
    close()
    hostId.value = id
    searchable = hostCanSearch
    await ask(undefined, (list) => {
      listed.value = list.repositories
      truncated.value = list.truncated
    })
    // Something may have been typed while the list was on its way.
    if (truncated.value) later()
  }

  function later() {
    clearTimeout(timer)
    const q = query.value
    if (q && searchable) timer = setTimeout(() => ask(q, (list) => { found.value = list.repositories }), PAUSE_MS)
  }

  watch(query, () => {
    // Until the list is here there is nothing to look beyond, and its request must not be dropped.
    if (!truncated.value) return
    reset()
    later()
  }, { flush: 'sync' })
  onScopeDispose(reset)

  return { hostId, search, query, matches, total: computed(() => listed.value.length), truncated, loading, error, open, close }
}

import type { FixSummary, FixView } from '~/utils/fixes'

/**
 * Asks the code host, once after the page shows, whether the open requests among these fixes have merged or
 * closed since: not every connection reports that by itself. Reloads the list when one has.
 */
export function useRequestStates(fixes: () => FixSummary[], reload: () => Promise<unknown>) {
  const api = useApi()
  let left = false
  onBeforeUnmount(() => { left = true })
  onMounted(async () => {
    let changed = false
    for (const f of fixes().filter((x) => x.state === 'pr_open')) {
      if (left) return
      try {
        changed = (await api<FixView>(`/api/fixes/${f.id}/refresh`, { method: 'POST' })).state !== 'pr_open' || changed
      } catch { /* The code host could not be reached. The page shows what is known. */ }
    }
    if (changed && !left) await reload()
  })
}

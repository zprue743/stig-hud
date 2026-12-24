import type { FixSummary } from '~/utils/fixes'
import { runningItems, type RunningScan } from '~/utils/running'

/**
 * Everything ASTRA is working on now in the reader's teams. The layout keeps it current from the live
 * event stream; a page that shows it only reads the shared copy.
 */
export function useRunning() {
  const { data, refresh } = useFetch<{ scans: RunningScan[]; fixes: FixSummary[] }>('/api/running', { key: 'running', default: () => ({ scans: [], fixes: [] }) })
  return { running: computed(() => runningItems(data.value)), refresh }
}

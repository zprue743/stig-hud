import type { NitroFetchOptions, NitroFetchRequest } from 'nitropack'

/** `$fetch` for the ASTRA API from the browser: adds the CSRF header and sends people who are signed out to the sign-in page. */
export function useApi() {
  const { boot } = useSession()
  return async function api<T = unknown>(url: string, opts: NitroFetchOptions<NitroFetchRequest> = {}): Promise<T> {
    try {
      return await $fetch<T>(url, { ...opts, headers: { ...(opts.headers as Record<string, string> | undefined), 'x-csrf-token': boot.value?.csrf ?? '' } })
    } catch (e) {
      if ((e as { statusCode?: number }).statusCode === 401 && import.meta.client) await navigateTo('/login', { external: true })
      throw e
    }
  }
}

/** The words to show for a failed request. */
export function errorText(e: unknown): string {
  const err = e as { statusMessage?: string; data?: { statusMessage?: string; message?: string }; message?: string }
  return err.data?.statusMessage ?? err.statusMessage ?? err.data?.message ?? err.message ?? 'Something went wrong.'
}

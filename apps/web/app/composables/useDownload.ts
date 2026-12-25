/**
 * Downloads a file from the API with a button rather than a link, so a refusal ("there is nothing
 * to report") is shown on the page instead of replacing it with an error.
 */
export function useDownload() {
  const busy = ref('')
  const error = ref('')
  async function download(url: string) {
    busy.value = url
    error.value = ''
    try {
      const res = await fetch(url, { credentials: 'same-origin' })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { statusMessage?: string; message?: string } | null
        throw new Error(body?.statusMessage ?? body?.message ?? 'The file could not be made.')
      }
      const given = res.headers.get('content-disposition') ?? ''
      const encoded = /filename\*=UTF-8''([^;]+)/.exec(given)?.[1]
      const name = encoded ? decodeURIComponent(encoded) : /filename="([^"]+)"/.exec(given)?.[1] ?? 'download'
      const href = URL.createObjectURL(await res.blob())
      const a = Object.assign(document.createElement('a'), { href, download: name })
      document.body.append(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(href)
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'The file could not be made.'
    } finally {
      busy.value = ''
    }
  }
  return { busy, error, download }
}

import { expect, test } from 'vitest'
import { hostFetch, MAX_ARCHIVE_BYTES } from '../server/codehost/http'

const serving = (chunks: number, size: number, headers: Record<string, string> = {}) => {
  let sent = 0
  const body = new ReadableStream<Uint8Array>({
    pull(c) { if (sent++ < chunks) c.enqueue(new Uint8Array(size)); else c.close() },
  })
  return { fetch: (async () => new Response(body, { headers })) as unknown as typeof fetch, sent: () => sent }
}

test('a download within the limit is returned whole', async () => {
  const s = serving(3, 1000)
  expect((await (await hostFetch(s.fetch, 'https://h.example/a', {}, 'Host')).bytes()).length).toBe(3000)
})

test('a download that announces more than the limit is refused before it is read', async () => {
  const s = serving(1, 10, { 'content-length': String(MAX_ARCHIVE_BYTES + 1) })
  await expect((await hostFetch(s.fetch, 'https://h.example/a', {}, 'Host')).bytes()).rejects.toThrow(/too large/i)
  expect(s.sent()).toBeLessThanOrEqual(1)
})

test('a download that keeps going past the limit is cut off instead of filling memory', async () => {
  const s = serving(1_000_000, 1_000_000)
  await expect((await hostFetch(s.fetch, 'https://h.example/a', {}, 'Host')).bytes(2_500_000)).rejects.toThrow(/too large/i)
  expect(s.sent()).toBeLessThan(10)
})

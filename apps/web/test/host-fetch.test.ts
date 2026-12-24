import { expect, test } from 'vitest'
import { hostFetch } from '../server/codehost/http'
import { CodeHostError } from '../server/codehost/types'

/** What Node's fetch throws: a bare "fetch failed" whose real reason is in `cause`. */
function failing(cause: unknown): typeof fetch {
  return (async () => { throw new TypeError('fetch failed', { cause }) }) as typeof fetch
}
const coded = (code: string, message = 'secret-looking detail https://user:pw@host') => Object.assign(new Error(message), { code })
async function reason(cause: unknown): Promise<string> {
  const e = await hostFetch(failing(cause), 'https://api.github.com/user/repos', {}, 'github.com', { waits: [] }).catch((x: unknown) => x)
  expect(e).toBeInstanceOf(CodeHostError)
  expect((e as CodeHostError).code).toBe('unreachable')
  return (e as CodeHostError).message
}

test('a failed request names the underlying cause instead of "fetch failed"', async () => {
  expect(await reason(coded('ENOTFOUND'))).toMatch(/github\.com could not be reached: its name could not be looked up.*ENOTFOUND/)
  expect(await reason(coded('ECONNREFUSED'))).toMatch(/refused.*ECONNREFUSED/)
  expect(await reason(coded('UND_ERR_CONNECT_TIMEOUT'))).toMatch(/timed out.*UND_ERR_CONNECT_TIMEOUT/)
  expect(await reason(coded('SELF_SIGNED_CERT_IN_CHAIN'))).toMatch(/certificate.*NODE_EXTRA_CA_CERTS.*SELF_SIGNED_CERT_IN_CHAIN/)
  expect(await reason(coded('ECONNRESET'))).toMatch(/closed.*ECONNRESET/)
})

test('several attempts that all failed are summed up by their causes', async () => {
  const many = Object.assign(new AggregateError([coded('ETIMEDOUT'), coded('ENETUNREACH')], 'all failed'), { code: 'ETIMEDOUT' })
  const said = await reason(many)
  expect(said).toMatch(/timed out/)
  expect(said).toMatch(/ETIMEDOUT/)
  expect(said).toMatch(/ENETUNREACH/)
})

test('the reason never repeats the error text, which can hold an address with credentials', async () => {
  for (const cause of [coded('ENOTFOUND'), coded('SOMETHING_NEW'), new Error('odd https://user:pw@host'), undefined]) {
    const said = await reason(cause)
    expect(said).not.toMatch(/user:pw|secret-looking/)
    expect(said).not.toMatch(/fetch failed/)
  }
  expect(await reason(coded('SOMETHING_NEW'))).toMatch(/SOMETHING_NEW/)
})

test('a request that gets no answer in time says so', async () => {
  const timeout = (async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }) as typeof fetch
  const e = await hostFetch(timeout, 'https://api.github.com/x', {}, 'github.com').catch((x: unknown) => x)
  expect((e as CodeHostError).message).toMatch(/did not answer within 60 seconds/)
})

/** Fails with the given causes in turn, then answers. */
function flaky(causes: unknown[]) {
  let calls = 0
  const impl = (async () => {
    const cause = causes[calls++]
    if (cause) throw new TypeError('fetch failed', { cause })
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { impl, calls: () => calls }
}

test('a connection that could not be made is tried again, waiting longer each time', async () => {
  const f = flaky([coded('UND_ERR_CONNECT_TIMEOUT'), coded('EAI_AGAIN')])
  const waited: number[] = []
  const r = await hostFetch(f.impl, 'https://api.github.com/user', { method: 'POST' }, 'github.com', { waits: [1000, 3000], sleep: async (ms) => { waited.push(ms) } })
  expect(await r.json()).toEqual({ ok: true })
  expect(f.calls()).toBe(3)
  expect(waited).toEqual([1000, 3000])
})

test('a network that stays down is reported after the last try', async () => {
  const f = flaky([coded('ENETUNREACH'), coded('ENETUNREACH'), coded('ENETUNREACH'), coded('ENETUNREACH')])
  const e = await hostFetch(f.impl, 'https://api.github.com/user', {}, 'github.com', { waits: [1, 1], sleep: async () => {} }).catch((x: unknown) => x)
  expect((e as CodeHostError).code).toBe('unreachable')
  expect(f.calls()).toBe(3)
})

test('a request that was cut off after it was sent is repeated only when it changes nothing', async () => {
  const post = flaky([coded('ECONNRESET')])
  await expect(hostFetch(post.impl, 'https://api.github.com/repos/a/b/pulls', { method: 'POST' }, 'github.com', { waits: [1], sleep: async () => {} })).rejects.toMatchObject({ code: 'unreachable' })
  expect(post.calls()).toBe(1)
  const get = flaky([coded('ECONNRESET')])
  await hostFetch(get.impl, 'https://api.github.com/user', {}, 'github.com', { waits: [1], sleep: async () => {} })
  expect(get.calls()).toBe(2)
})

test('a certificate problem is not retried', async () => {
  const f = flaky([coded('SELF_SIGNED_CERT_IN_CHAIN')])
  await expect(hostFetch(f.impl, 'https://git.example/api', {}, 'git.example', { waits: [1], sleep: async () => {} })).rejects.toMatchObject({ code: 'unreachable' })
  expect(f.calls()).toBe(1)
})

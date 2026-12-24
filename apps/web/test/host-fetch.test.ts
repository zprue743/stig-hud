import { expect, test } from 'vitest'
import { hostFetch } from '../server/codehost/http'
import { CodeHostError } from '../server/codehost/types'

/** What Node's fetch throws: a bare "fetch failed" whose real reason is in `cause`. */
function failing(cause: unknown): typeof fetch {
  return (async () => { throw new TypeError('fetch failed', { cause }) }) as typeof fetch
}
const coded = (code: string, message = 'secret-looking detail https://user:pw@host') => Object.assign(new Error(message), { code })
async function reason(cause: unknown): Promise<string> {
  const e = await hostFetch(failing(cause), 'https://api.github.com/user/repos', {}, 'github.com').catch((x: unknown) => x)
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

import { expect, test } from 'vitest'
import { testApp } from './helpers/app'
import { useTestDb } from './helpers/db'
import { seedMiniBenchmark, seedNextRelease } from './helpers/seed'

const db = useTestDb()

test('health answers without sign-in and names the newest release of each STIG in the catalog', async () => {
  const app = await testApp()
  const anyone = { get: async (url: string) => ({ body: await (await app(new Request(`http://localhost${url}`))).json() }) }
  expect((await anyone.get('/api/health')).body).toEqual({ ok: true, catalog: {} })
  await seedMiniBenchmark(db())
  expect((await anyone.get('/api/health')).body).toEqual({ ok: true, catalog: { asd: 'V6R5' } })
  await seedNextRelease(db())
  expect((await anyone.get('/api/health')).body).toEqual({ ok: true, catalog: { asd: 'V6R6' } })
})

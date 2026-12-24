import { expect, test } from '@playwright/test'

/**
 * The container smoke test. It runs against a deployment that is already up, not the test server:
 *   docker compose up --build -d
 *   SMOKE_URL=http://localhost:3000 pnpm --filter @astra/web smoke
 * It has its own Playwright configuration, which starts no server and resets no database.
 * Without SMOKE_URL it is skipped, so the ordinary end-to-end run is unaffected.
 */
const base = process.env.SMOKE_URL?.replace(/\/+$/, '')
test.skip(!base, 'Set SMOKE_URL to a running deployment to run the smoke test.')

test('a fresh deployment is healthy, has the bundled STIG release and shows the sign-in page', async ({ page, request }) => {
  const health = await request.get(`${base}/api/health`)
  expect(health.status()).toBe(200)
  // The release moves on when DISA publishes a new one, so only its shape is checked.
  const body = (await health.json()) as { ok: boolean; catalog: Record<string, string> }
  expect(body.ok).toBe(true)
  expect(body.catalog.asd).toMatch(/^V\d+R\d+$/)

  await page.goto(`${base}/`)
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible()
  // Nothing is readable before sign-in.
  expect((await request.get(`${base}/api/repositories`)).status()).toBe(401)
})

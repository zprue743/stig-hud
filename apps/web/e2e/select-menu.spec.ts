import { expect, test, type Page } from '@playwright/test'
import { signIn } from './helpers/session'

// More models than any window has room for. The answers are stood in for: these tests have no keys.
const provider = (id: string, kind: string, name: string, models: string[]) => ({ id, kind, name, baseUrl: null, hasKey: true, keyLast4: 'AAAA', aws: null, reachable: true, models, tested: {}, refused: {}, error: null, lastTestedAt: '2026-12-24T12:00:00.000Z' })
const providers = [
  provider('p1', 'openai', 'OpenAI', ['gpt-6-luna', 'gpt-6.2-sol']),
  provider('p2', 'anthropic', 'Anthropic', Array.from({ length: 16 }, (_, i) => `claude-model-${i + 1}`)),
  provider('p3', 'google', 'Google', Array.from({ length: 30 }, (_, i) => `gemini-model-${i + 1}`)),
]
const roles = ['profile', 'assess', 'verify', 'fix'].map((role) => ({ role, providerConfigId: 'p3', modelId: 'gemini-model-20', label: null, structuredOutput: true, available: true }))

async function openProviders(page: Page) {
  await signIn(page)
  await page.route('**/api/providers', (r) => r.fulfill({ json: { providers } }))
  await page.route('**/api/model-roles', (r) => r.fulfill({ json: { roles } }))
  // Reached by a link, so the browser and not the server asks for the providers.
  await page.goto('/admin/teams', { waitUntil: 'networkidle' })
  await page.getByRole('link', { name: 'AI providers' }).click()
  await expect(page.getByRole('heading', { name: 'Which model does which job' })).toBeVisible()
}

for (const [width, height] of [[1280, 800], [375, 667]] as const) {
  test(`the model menu stays in a ${width} by ${height} window and lines up with its button`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openProviders(page)
    for (const job of ['Profile', 'Fix']) {
      const button = page.getByRole('combobox', { name: `Model for ${job}` })
      // The worst place for the menu: the button in the middle, with as little room above as below.
      await button.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await button.click()
      const menu = page.locator('.app-select-list[data-state=open]')
      await expect(menu).toBeVisible()
      await expect(page.getByRole('option', { name: 'gemini-model-20' })).toBeInViewport()
      await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
      const m = (await menu.boundingBox())!
      const b = (await button.boundingBox())!
      expect(m.y, `${job}: the top of the menu is cut off`).toBeGreaterThanOrEqual(0)
      expect(m.y + m.height, `${job}: the bottom of the menu is cut off`).toBeLessThanOrEqual(height)
      expect(Math.abs(m.x - b.x), `${job}: the menu does not start where its button starts`).toBeLessThanOrEqual(1)
      expect(Math.abs(m.width - b.width), `${job}: the menu and its button differ in width`).toBeLessThanOrEqual(1)
      // The first provider can be reached by scrolling the menu.
      await page.getByRole('option', { name: 'gpt-6-luna' }).scrollIntoViewIfNeeded()
      await expect(page.getByRole('option', { name: 'gpt-6-luna' })).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Escape')
      await expect(menu).toBeHidden()
    }
  })
}

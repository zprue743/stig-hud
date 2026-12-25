import { expect, test } from '@playwright/test'
import { seedChecklist, signIn } from './helpers/session'

for (const colorScheme of ['dark', 'light'] as const) {
  test(`a page that does not exist is ASTRA's own, with the marking and a way back, in ${colorScheme}`, async ({ browser }) => {
    const page = await (await browser.newContext({ colorScheme })).newPage()
    await signIn(page)
    const res = await page.goto('/no/such/page')
    expect(res!.status()).toBe(404)
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible()
    await expect(page.getByLabel('Classification marking')).toHaveText('UNCLASSIFIED')
    // With no theme chosen the page follows the browser: light text in dark mode, dark text in light mode.
    const ink = await page.getByRole('heading', { name: 'Not found' }).evaluate((el) => {
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.fillStyle = getComputedStyle(el).color
      ctx.fillRect(0, 0, 1, 1)
      return ctx.getImageData(0, 0, 1, 1).data[1]!
    })
    if (colorScheme === 'dark') expect(ink).toBeGreaterThan(170)
    else expect(ink).toBeLessThan(90)
    await page.getByRole('link', { name: 'Go to the start page' }).click()
    await expect(page.getByRole('heading', { name: 'Repositories', level: 1 })).toBeVisible()
  })
}

test('a failed sign-in says why, and an address cannot put its own words on the page', async ({ page }) => {
  await page.goto('/login?error=cancelled')
  await expect(page.getByRole('alert')).toContainText('The sign-in was cancelled')
  await page.goto('/login?error=Call%20555-0100%20now')
  await expect(page.getByRole('alert')).toHaveText('The sign-in did not work. Try again.')
})

test('the security policy is sent and every page works under it', async ({ page }) => {
  const refused: string[] = []
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) refused.push(m.text()) })
  const session = await signIn(page)
  const { repositoryId } = await seedChecklist(session, 'Policy team', 'acme/policy')
  for (const path of ['/', `/repos/${repositoryId}`, `/repos/${repositoryId}/checklist/V-222400`, `/repos/${repositoryId}/reporting`, '/library', '/admin/code-hosts', '/admin/providers', '/admin/settings', '/no/such/page']) {
    const res = await page.goto(path, { waitUntil: 'load' })
    const headers = res!.headers()
    const nonce = /'nonce-([^']+)'/.exec(headers['content-security-policy'] ?? '')?.[1]
    expect(nonce, path).toBeTruthy()
    expect(headers['content-security-policy'], path).toContain("frame-ancestors 'none'")
    expect(headers['x-content-type-options'], path).toBe('nosniff')
    expect(headers['strict-transport-security'], 'not over plain http').toBeUndefined()
  }
  expect(refused).toEqual([])
  // An inline script with no nonce does not run.
  await page.evaluate(() => { const s = document.createElement('script'); s.textContent = 'window.injected = true'; document.body.append(s) })
  expect(await page.evaluate(() => (window as unknown as { injected?: boolean }).injected)).toBeUndefined()
})

test('evidence can be attached and removed again', async ({ page }) => {
  const session = await signIn(page)
  const { repositoryId } = await seedChecklist(session, 'Policy team', 'acme/policy')
  await page.goto(`/repos/${repositoryId}/checklist/V-222401`)
  const box = page.getByRole('region', { name: 'Evidence' })
  await box.getByRole('button', { name: 'Note' }).click()
  await box.getByLabel('Note', { exact: true }).last().fill('Wrong rule.')
  await box.getByRole('button', { name: 'Attach evidence' }).click()
  await box.getByRole('button', { name: 'Remove Wrong rule.' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove evidence' }).click()
  await expect(box.getByText('Nothing attached.')).toBeVisible()
  await expect(page.getByRole('region', { name: 'History' })).toContainText('removed a note from the evidence')
})

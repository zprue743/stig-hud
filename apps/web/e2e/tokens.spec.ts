import { expect, test } from '@playwright/test'
import { signIn } from './helpers/session'

test('a token may start scans only when that is ticked, and the MCP server can be downloaded', async ({ page }) => {
  await signIn(page)
  await page.goto('/tokens')
  // The page fills in its own address once it is live.
  await expect(page.getByLabel('Command for Claude Code')).toContainText(`ASTRA_URL=${new URL(page.url()).origin}`)
  for (const [name, scans] of [['Reader', false], ['Scanner', true]] as const) {
    await page.getByLabel('Name', { exact: true }).fill(name)
    if (scans) await page.getByRole('checkbox', { name: /May start scans/ }).click()
    await page.getByRole('button', { name: 'Make token' }).click()
    await expect(page.getByRole('row', { name: new RegExp(name) })).toContainText(scans ? 'May start' : 'No')
  }
  // The command carries the token just made, wraps instead of running off the side, and can be copied.
  const command = page.getByLabel('Command for Claude Code')
  await expect(command).toContainText(await page.getByLabel('The new token').inputValue())
  expect(await command.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0)
  await expect(page.getByRole('button', { name: 'Copy command' })).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(command).toContainText('astra_...')
  const file = await page.request.get(await page.getByRole('link', { name: 'Download the MCP server' }).getAttribute('href') ?? '')
  expect(file.ok()).toBe(true)
  expect(await file.text()).toContain('propose_status')

  await page.setViewportSize({ width: 390, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})

import { expect, test } from '@playwright/test'
import { signIn } from './helpers'

/**
 * One pass through what a deployer most needs to see working: the gateway, sign-in through
 * Keycloak, the database, and the STIG content inside the image.
 */
test('an admin signs in, finds the bundled STIG, starts a checklist and a decision survives a reload', async ({ page }) => {
  await signIn(page, 'astra-admin')

  await page.goto('/library')
  await expect(page.getByRole('heading', { level: 1, name: 'STIG library' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'V6R5' })).toBeVisible()

  // Left behind by an earlier run or by the upgrade test: use it instead of adding a second one.
  await page.goto('/')
  const existing = page.getByRole('link', { name: /acme\/journey/ })
  if (await existing.count()) await existing.first().click()
  else {
    await page.getByRole('button', { name: 'Add a repository' }).click()
    await page.getByLabel('Name or path').fill('acme/journey')
    await page.getByRole('button', { name: 'Add repository' }).click()
    await page.getByRole('button', { name: 'Start checklist' }).click()
  }
  await page.getByRole('link', { name: 'Checklist', exact: true }).first().click()
  await expect(page.getByRole('heading', { name: 'Every rule in the checklist' })).toBeVisible()
  await expect(page.locator('a[data-cell]')).toHaveCount(286)

  await page.locator('a[data-cell][aria-label^="V-222607"]').click()
  await page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Not applicable' }).click()
  await page.getByLabel('Comments').fill('This application has no database.')
  await page.getByRole('button', { name: 'Save decision' }).click()
  await expect(page.getByText('Saved as Not applicable.')).toBeVisible()

  await page.reload()
  await expect(page.getByLabel('Comments')).toHaveValue('This application has no database.')
})

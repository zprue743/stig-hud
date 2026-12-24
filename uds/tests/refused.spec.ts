import { expect, test } from '@playwright/test'
import { submitSignIn } from './helpers'

test('someone in no mapped group is turned away with a reason, and sees nothing of ASTRA', async ({ page }) => {
  await submitSignIn(page, 'astra-nobody')
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByRole('alert')).toBeVisible()
  await page.goto('/')
  await expect(page).toHaveURL(/\/login/)
})

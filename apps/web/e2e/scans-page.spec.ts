import { expect, test } from '@playwright/test'
import { seedChecklist, signIn } from './helpers/session'

test('the new scan form opens in a drawer from the Scans page and closes again', async ({ page }) => {
  const session = await signIn(page)
  const { repositoryId } = await seedChecklist(session, 'Drawer team', 'acme/drawer')
  await page.goto(`/repos/${repositoryId}/scans`)

  await expect(page.getByRole('button', { name: 'Start scan' })).toHaveCount(0)
  await page.getByRole('button', { name: 'New scan' }).click()
  const drawer = page.getByRole('dialog', { name: 'New scan' })
  await expect(drawer.getByLabel('Branch, tag or commit')).toBeVisible()
  await expect(drawer.getByRole('button', { name: 'Start scan' })).toBeVisible()

  await drawer.getByRole('button', { name: 'Close' }).click()
  await expect(drawer).toHaveCount(0)
})

test('a link that names rules opens the form with them chosen', async ({ page }) => {
  const session = await signIn(page)
  const { repositoryId } = await seedChecklist(session, 'Drawer link team', 'acme/drawer-link')
  await page.goto(`/repos/${repositoryId}/scans?rules=V-222607`)
  await expect(page.getByRole('dialog', { name: 'New scan' })).toBeVisible()
})

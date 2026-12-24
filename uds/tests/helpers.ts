import { expect, type Page } from '@playwright/test'

/** The password `uds run test:keycloak` gives every test person. */
const PASSWORD = process.env.TEST_PASSWORD ?? 'unicorn123!@#UN'

/** Goes through ASTRA's sign-in page and the Keycloak form. Does not wait for where ASTRA sends the person next. */
export async function submitSignIn(page: Page, username: string): Promise<void> {
  await page.goto('/login')
  await page.getByRole('link', { name: 'Sign in with your organization account' }).click()
  await page.getByLabel('Username or email').fill(username)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign In' }).click()
}

/** Signs in and waits until ASTRA shows its own pages. */
export async function signIn(page: Page, username: string): Promise<void> {
  await submitSignIn(page, username)
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
}

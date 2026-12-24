import { expect, test } from '@playwright/test'
import { signIn } from './helpers'

/**
 * The bundle's test configuration has two teams, Payments and Ledger, and a leadership group that
 * may only read Payments' reports. Each person gets their own browser session.
 */
test('members of two teams cannot open each other\'s repository, and a report reader sees only Reporting', async ({ browser }) => {
  const payments = await (await browser.newContext()).newPage()
  await signIn(payments, 'astra-payments')
  await payments.goto('/')
  if (!(await payments.getByRole('link', { name: 'payments/api' }).count())) {
    await payments.getByRole('button', { name: 'Add a repository' }).click()
    await payments.getByLabel('Name or path').fill('payments/api')
    await payments.getByRole('button', { name: 'Add repository' }).click()
  } else await payments.getByRole('link', { name: 'payments/api' }).first().click()
  await expect(payments).toHaveURL(/\/repos\/[0-9a-f-]+/)
  const repository = new URL(payments.url()).pathname

  const ledger = await (await browser.newContext()).newPage()
  await signIn(ledger, 'astra-ledger')
  await ledger.goto('/')
  await expect(ledger.getByRole('link', { name: 'payments/api' })).toHaveCount(0)
  // A record in a team the person cannot see answers as if it did not exist.
  const id = repository.split('/')[2]
  expect((await ledger.request.get(`/api/repositories/${id}`)).status()).toBe(404)
  expect((await payments.request.get(`/api/repositories/${id}`)).status()).toBe(200)

  const leader = await (await browser.newContext()).newPage()
  await signIn(leader, 'astra-leader')
  const links = leader.getByRole('navigation', { name: 'Main' }).getByRole('link')
  await expect(links).toHaveText(['Reporting'])
  expect((await leader.request.get(`/api/repositories/${id}/settings`)).status()).not.toBe(200)
})

import { expect, test } from '@playwright/test'
import { ensureTeam, signIn } from './helpers/session'

// The answers of the code host are stood in for: these tests have none to talk to.
test('the repository list narrows while typing, with one request for the list', async ({ page }) => {
  const session = await signIn(page)
  await ensureTeam(session, 'Picker team')
  const host = { id: 'h1', kind: 'github', name: 'Main host', baseUrl: 'https://github.com', authKind: 'token', hasCredentials: true, tokenExpiresAt: null, expiresSoon: false, expired: false, webhookMode: 'poll', capabilities: { read: true }, lastTestedAt: null, repositoryCount: 0, repositories: [] }
  const kinds = [{ kind: 'github', label: 'GitHub', defaultUrl: 'https://github.com', selfHosted: 'GitHub Enterprise', tokenHelp: '', app: true }]
  await page.route('**/api/admin/code-hosts', (route) => route.fulfill({ json: { hosts: [host], kinds } }))
  let asked = 0
  await page.route('**/api/admin/code-hosts/h1/repositories*', (route) => {
    asked++
    return route.fulfill({ json: { truncated: false, repositories: ['payments-api', 'site', 'ghost-theme', 'ghost-ui', 'tools'].map((n) => ({ externalId: n, fullPath: `acme/${n}`, defaultBranch: 'main', private: true, connected: false })) } })
  })
  // Reached by a link, so the browser and not the server asks for the connections.
  await page.goto('/admin/teams')
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: 'Code hosts' }).click()

  await page.getByRole('button', { name: 'Connect a repository' }).click()
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(5)
  await page.getByRole('searchbox', { name: 'Search repositories' }).pressSequentially('gho')
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(2)
  await expect(page.getByText('2 matches')).toBeVisible()
  expect(asked).toBe(1)
})

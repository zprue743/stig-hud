import { expect, test } from '@playwright/test'
import { ensureTeam, seedChecklist, signIn } from './helpers/session'

test('a reviewer adds a repository, starts a checklist, marks a rule Open and exports it', async ({ page }) => {
  const session = await signIn(page)
  await ensureTeam(session, 'Demo team')

  await page.goto('/')
  await page.getByRole('button', { name: 'Add a repository' }).click()
  await page.getByLabel('Name or path').fill('acme/demo')
  await page.getByRole('button', { name: 'Add repository' }).click()

  await expect(page.getByRole('heading', { name: 'This repository has no checklist yet' })).toBeVisible()
  await page.getByRole('button', { name: 'Start checklist' }).click()
  await expect(page.getByRole('heading', { name: 'Every rule in the checklist' })).toBeVisible()
  await expect(page.locator('a[data-cell]')).toHaveCount(286)

  await page.getByRole('link', { name: 'V-222607, Not reviewed' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('SQL Injection')
  await page.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Open' }).click()
  await page.getByRole('button', { name: 'Save decision' }).click()
  await expect(page.getByRole('alert')).toContainText('Open needs finding details')
  await page.getByLabel('Finding details, exported to the checklist').fill('The reports endpoint builds SQL from request parameters.')
  await page.getByRole('button', { name: 'Save decision' }).click()
  await expect(page.getByText('Saved as Open.')).toBeVisible()
  await expect(page.getByText('admin marked Open')).toBeVisible()

  await page.getByRole('link', { name: 'Checklist', exact: true }).first().click()
  const download = page.waitForEvent('download')
  await page.getByRole('link', { name: 'CKLB' }).click()
  const file = await (await download).createReadStream()
  let text = ''
  for await (const chunk of file) text += chunk
  const rule = (JSON.parse(text).stigs[0].rules as { group_id: string; status: string; finding_details: string }[]).find((r) => r.group_id === 'V-222607')!
  expect(rule.status).toBe('open')
  expect(rule.finding_details).toContain('builds SQL')
  expect(text.replace(/\s/g, '')).toContain('"status":"open"')

  // Merge an edited copy of the export back in: the preview lists the one change, and applying it updates the rule.
  const edited = JSON.parse(text)
  const other = (edited.stigs[0].rules as { group_id: string; status: string; comments: string }[]).find((r) => r.group_id === 'V-222400')!
  other.status = 'not_applicable'
  other.comments = 'No SAML or WS-Security in this application.'
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Import a checklist file' }).click()
  await (await chooser).setFiles({ name: 'edited.cklb', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(edited)) })
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Import from edited.cklb')
  await expect(dialog.getByRole('listitem')).toHaveCount(1)
  await expect(dialog.getByRole('listitem')).toContainText('V-222400')
  await dialog.getByRole('button', { name: 'Import 1 answer' }).click()
  await expect(page.getByText('Imported 1 answer from edited.cklb.')).toBeVisible()
  await page.getByPlaceholder('Search by rule ID').fill('V-222400')
  await expect(page.getByRole('row').filter({ hasText: 'V-222400' })).toContainText('Not applicable')
})

test('the repository switcher and the page agree on which repository is open', async ({ page }) => {
  const session = await signIn(page)
  const { repositoryId } = await seedChecklist(session, 'Demo team', 'acme/switcher')
  await page.goto(`/repos/${repositoryId}`)
  const switcher = page.getByLabel('Repository').first()
  await expect(switcher).toHaveText(/acme\/switcher/)
  await expect(page.getByRole('link', { name: 'Checklist' })).toBeVisible()

  // Back on the list no repository is open, so the switcher must not go on naming one.
  await page.getByRole('link', { name: 'Repositories', exact: true }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(switcher).toHaveText(/Choose a repository/)
  await expect(page.getByRole('link', { name: 'Checklist' })).toHaveCount(0)

  // The whole row opens the repository and says where it stands.
  const row = page.getByRole('link', { name: /acme\/switcher/ })
  await expect(row).toContainText(/rules, none reviewed yet|not reviewed/)
  await row.click()
  await expect(page).toHaveURL(new RegExp(`/repos/${repositoryId}`))
  await expect(switcher).toHaveText(/acme\/switcher/)
})

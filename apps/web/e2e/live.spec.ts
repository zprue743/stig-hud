import { expect, test } from '@playwright/test'
import { ensureTeam, signIn } from './helpers/session'

test('a change made in one browser shows in another without reloading, and after being offline', async ({ browser }) => {
  const first = await (await browser.newContext()).newPage()
  const session = await signIn(first, 'admin')
  const teamId = await ensureTeam(session, 'Live team')
  const post = (url: string, data: unknown) => session.request.post(url, { data, headers: { 'x-csrf-token': session.csrf } })
  const repo = await (await post('/api/repositories', { teamId, fullPath: 'acme/live' })).json()
  const versions = (await (await session.request.get('/api/library')).json()).versions as { id: string }[]
  await post('/api/checklists', { repositoryId: repo.id, versionId: versions[0]!.id })

  const secondContext = await browser.newContext()
  const second = await secondContext.newPage()
  await signIn(second, 'admin')
  await second.goto(`/repos/${repo.id}/checklist?q=V-222607`)
  const row = second.getByRole('row').filter({ hasText: 'V-222607' })
  await expect(row).toContainText('Not reviewed')

  await first.goto(`/repos/${repo.id}/checklist/V-222607`)
  await first.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Open' }).click()
  await first.getByLabel('Finding details, exported to the checklist').fill('Seen live.')
  await first.getByRole('button', { name: 'Save decision' }).click()
  await expect(first.getByText('Saved as Open.')).toBeVisible()
  await expect(row).toContainText('Open', { timeout: 2000 })

  await second.goto(`/repos/${repo.id}`)
  const openTile = second.getByRole('link', { name: /Open findings/ })
  await expect(openTile).toContainText('1')

  // While the second browser is offline the first changes the rule again; the second catches up when it is back.
  await secondContext.setOffline(true)
  await first.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Not applicable' }).click()
  await first.getByLabel('Comments').fill('Not used here.')
  await first.getByRole('button', { name: 'Save decision' }).click()
  await expect(first.getByText('Saved as Not applicable.')).toBeVisible()
  await secondContext.setOffline(false)
  await expect(openTile).toContainText('0', { timeout: 15_000 })
})

test('two people editing the same rule: the second is told and nothing is overwritten', async ({ browser }) => {
  const a = await (await browser.newContext()).newPage()
  const session = await signIn(a, 'admin')
  const teamId = await ensureTeam(session, 'Live team')
  const post = (url: string, data: unknown) => session.request.post(url, { data, headers: { 'x-csrf-token': session.csrf } })
  const repo = await (await post('/api/repositories', { teamId, fullPath: 'acme/both' })).json()
  const versions = (await (await session.request.get('/api/library')).json()).versions as { id: string }[]
  await post('/api/checklists', { repositoryId: repo.id, versionId: versions[0]!.id })
  const b = await (await browser.newContext()).newPage()
  await signIn(b, 'admin')
  await a.goto(`/repos/${repo.id}/checklist/V-222607`)
  await b.goto(`/repos/${repo.id}/checklist/V-222607`)

  await b.getByLabel('Comments').fill('My half-written note.')
  await a.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Open' }).click()
  await a.getByLabel('Finding details, exported to the checklist').fill('First writer.')
  await a.getByRole('button', { name: 'Save decision' }).click()

  await expect(b.getByText('Someone else changed this rule while you were editing.')).toBeVisible()
  await expect(b.getByLabel('Comments')).toHaveValue('My half-written note.')
  await b.getByRole('button', { name: 'Show their change' }).click()
  await expect(b.getByLabel('Finding details, exported to the checklist')).toHaveValue('First writer.')
})

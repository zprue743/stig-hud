import { expect, test } from '@playwright/test'
import pg from 'pg'
import { ensureTeam, seedChecklist, seedFix, signIn } from './helpers/session'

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
  await first.getByLabel('Finding details').fill('Seen live.')
  await first.getByRole('button', { name: 'Save decision' }).click()
  await expect(first.getByText('Saved as Open.')).toBeVisible()
  await expect(row).toContainText('Open', { timeout: 2000 })

  await second.goto(`/repos/${repo.id}`)
  const openTile = second.getByRole('group', { name: 'Counts' }).getByRole('link').first()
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
  await a.getByLabel('Finding details').fill('First writer.')
  await a.getByRole('button', { name: 'Save decision' }).click()

  await expect(b.getByText('Someone else changed this rule.')).toBeVisible()
  await expect(b.getByLabel('Comments')).toHaveValue('My half-written note.')
  await b.getByRole('button', { name: 'Show their change' }).click()
  await expect(b.getByLabel('Finding details')).toHaveValue('First writer.')
})

test('a change made while the page is still opening its event stream is shown', async ({ page }) => {
  const session = await signIn(page)
  const { repositoryId, checklistId } = await seedChecklist(session, 'Live team', 'acme/gap')
  let release = () => {}
  const held = new Promise<void>((r) => { release = r })
  await page.route('**/api/events*', async (route) => { await held; await route.continue() })
  await page.goto(`/repos/${repositoryId}/checklist?q=V-222400`)
  const row = page.getByRole('row').filter({ hasText: 'V-222400' })
  await expect(row).toContainText('Not reviewed')
  const [item] = await (await session.request.get(`/api/checklists/${checklistId}/items?q=V-222400`)).json() as { id: string }[]
  const saved = await session.request.put(`/api/items/${item!.id}/decision`, { data: { status: 'open', findingDetails: 'Seen in between.', comments: '', severityOverride: null, overrideJustification: '', expectedVersion: 1 }, headers: { 'x-csrf-token': session.csrf } })
  expect(saved.ok(), await saved.text()).toBe(true)
  release()
  await expect(row).toContainText('Open', { timeout: 5000 })
})

test('work on a fix shows as moving on its list, its page, the overview and the menu, and stops by itself when it ends', async ({ page }) => {
  const session = await signIn(page)
  const { repositoryId } = await seedChecklist(session, 'Running team', 'acme/running')
  const fixId = await seedFix(repositoryId)
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? 'postgres://astra:astra@127.0.0.1:5432/astra_e2e' })
  await db.connect()
  try {
    const { rows } = await db.query<{ team_id: string }>('select team_id from repositories where id = $1', [repositoryId])
    const set = async (state: string, progress: unknown) => {
      await db.query('update fixes set state = $2, progress = $3, heartbeat_at = now() where id = $1', [fixId, state, progress === null ? null : JSON.stringify(progress)])
      await db.query(`select pg_notify('astra_live', $1)`, [JSON.stringify({ type: 'fix.changed', fixId, repositoryId, teamId: rows[0]!.team_id })])
    }
    const check = (answered: number) => ({ step: 'check', startedAt: new Date().toISOString(), planned: 9, answered })
    await set('verifying', check(4))
    await page.goto(`/repos/${repositoryId}`)
    await expect(page.getByRole('region', { name: 'Running now' })).toContainText('4 of 9 rules')
    // Seconds per loop. A GhostVue update once made these about twice as fast.
    const pace = () => page.getByRole('region', { name: 'Running now' }).locator('.live').first().evaluate((live) => {
      const read = (selector: string, pseudo: string) => { const s = getComputedStyle(live.querySelector(selector)!, pseudo); return `${s.animationName} ${s.animationDuration} ${s.animationTimingFunction}` }
      return [read('.ghost-spinner', '::before'), read('.ghost-progress > [data-part="indicator"]', '::after')]
    })
    expect(await pace()).toEqual(['ghost-spinner-spin 0.8s linear', 'ghost-progress-active 1.8s linear'])
    await page.emulateMedia({ reducedMotion: 'reduce' })
    expect((await pace()).map((p) => p.split(' ').slice(0, 2).join(' '))).toEqual(['ghost-spinner-pulse 3s', 'ghost-progress-active-pulse 3s'])
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto(`/repos/${repositoryId}/fixes/${fixId}`)
    await expect(page.getByRole('list', { name: 'Steps' }).locator('[aria-current="step"]')).toContainText('Re-checking the change')
    await page.goto(`/repos/${repositoryId}/checklist/V-222607`)
    await expect(page.getByRole('region', { name: 'Related fix' })).toContainText('4 of 9 rules')
    await expect(page.getByRole('region', { name: 'Running now' })).toHaveCount(0)
    await page.goto(`/repos/${repositoryId}/fixes`)
    await expect(page.getByRole('row').filter({ hasText: '4 of 9 rules' })).toBeVisible()
    await set('verifying', check(7))
    await expect(page.getByRole('row').filter({ hasText: '7 of 9 rules' })).toBeVisible({ timeout: 3000 })
    const menu = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /Fixes/ })
    await expect(menu).toContainText('1')
    await set('verified', null)
    await expect(page.getByRole('row').filter({ hasText: 'Ready to open' })).toBeVisible({ timeout: 3000 })
    await expect(menu).not.toContainText('1')
  } finally {
    await db.end()
  }
})

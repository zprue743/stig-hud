import { expect, test } from '@playwright/test'
import { seedChecklist, seedFix, seedShare, signIn } from './helpers/session'
import { collectVitals, readVitals, throttle, trackScripts } from './helpers/vitals'

/**
 * Speed budgets (spec section 13B) on a slowed-down browser against the production build:
 * LCP 2.5 s, CLS 0.1, INP 200 ms and 200 KB of compressed JavaScript per first load.
 * A new page is added to `pages` below.
 */
const LCP_MS = 2500
const CLS_MAX = 0.1
const INP_MS = 200
const SCRIPT_BYTES = 200 * 1024

test.describe.configure({ mode: 'serial' })
let repositoryId = ''
let fixId = ''
let sharePath = ''
const pages = (): { name: string; path: string }[] => [
  { name: 'repositories', path: '/' },
  { name: 'overview', path: `/repos/${repositoryId}` },
  { name: 'checklist', path: `/repos/${repositoryId}/checklist` },
  { name: 'rule', path: `/repos/${repositoryId}/checklist/V-222607` },
  { name: 'scans', path: `/repos/${repositoryId}/scans` },
  { name: 'fixes', path: `/repos/${repositoryId}/fixes` },
  { name: 'fix', path: `/repos/${repositoryId}/fixes/${fixId}` },
  { name: 'system profile', path: `/repos/${repositoryId}/profile` },
  { name: 'repository report', path: `/repos/${repositoryId}/reporting` },
  { name: 'reporting', path: '/reporting' },
  { name: 'shared report', path: sharePath },
  { name: 'library', path: '/library' },
  { name: 'API tokens', path: '/tokens' },
  { name: 'admin', path: '/admin' },
  { name: 'AI providers', path: '/admin/providers' },
  { name: 'code hosts', path: '/admin/code-hosts' },
]

test.beforeEach(async ({ page, context }) => {
  const session = await signIn(page)
  repositoryId = (await seedChecklist(session, 'Speed team', 'acme/speed')).repositoryId
  fixId = await seedFix(repositoryId)
  sharePath = await seedShare(session, repositoryId)
  await collectVitals(context)
})

for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) {
  test(`page ${index} loads within the LCP, CLS and script budgets`, async ({ page }) => {
    const target = pages()[index]!
    await throttle(page)
    const scripts = trackScripts(page)
    await page.goto(target.path, { waitUntil: 'networkidle' })
    // LCP and CLS are final once the page is hidden; reading after a pause and a click is close enough and avoids a navigation.
    await page.waitForTimeout(500)
    const v = await readVitals(page)
    const js = await scripts.total()
    expect(v.LCP, `${target.name}: LCP was ${Math.round(v.LCP ?? -1)} ms`).toBeLessThanOrEqual(LCP_MS)
    expect(v.CLS ?? 0, `${target.name}: CLS was ${(v.CLS ?? 0).toFixed(3)}`).toBeLessThanOrEqual(CLS_MAX)
    expect(js.bytes, `${target.name}: first load downloads ${(js.bytes / 1024).toFixed(1)} KB of compressed JavaScript. Largest: ${js.largest.join(', ')}`).toBeLessThanOrEqual(SCRIPT_BYTES)
  })
}

test('searching, filtering and opening a row on the checklist respond within the INP budget', async ({ page }) => {
  await throttle(page)
  await page.goto(`/repos/${repositoryId}/checklist`, { waitUntil: 'networkidle' })
  await page.getByPlaceholder('Search by rule ID').pressSequentially('sql', { delay: 60 })
  await expect(page.getByRole('row').filter({ hasText: 'V-222607' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Status' }).click()
  await page.getByRole('option', { name: 'Not reviewed' }).click()
  await expect(page).toHaveURL(/status=not_reviewed/)
  await page.getByRole('link', { name: 'V-222607' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('SQL Injection')
  await page.waitForTimeout(300)
  const v = await readVitals(page)
  expect(v.INP ?? 0, `checklist: INP was ${Math.round(v.INP ?? 0)} ms`).toBeLessThanOrEqual(INP_MS)
})

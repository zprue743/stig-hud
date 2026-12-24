import { expect, test, type Page } from '@playwright/test'
import { seedChecklist, seedFix, seedShare, signIn } from './helpers/session'

/** Every page works from 360 pixels wide (spec section 13B). A new page is added to `pages` below. */
const WIDTHS = [360, 768, 1280, 1920]
let repositoryId = ''
let fixId = ''
let sharePath = ''
const pages = (): { name: string; path: string; primary?: { role: 'button' | 'link'; name: string | RegExp } }[] => [
  { name: 'repositories', path: '/', primary: { role: 'button', name: 'Add a repository' } },
  { name: 'overview', path: `/repos/${repositoryId}`, primary: { role: 'link', name: 'CKLB' } },
  { name: 'checklist', path: `/repos/${repositoryId}/checklist`, primary: { role: 'button', name: 'Import a checklist file' } },
  { name: 'rule', path: `/repos/${repositoryId}/checklist/V-222607`, primary: { role: 'button', name: 'Save decision' } },
  { name: 'scans', path: `/repos/${repositoryId}/scans`, primary: { role: 'button', name: 'Start scan' } },
  { name: 'fixes', path: `/repos/${repositoryId}/fixes` },
  { name: 'fix', path: `/repos/${repositoryId}/fixes/${fixId}`, primary: { role: 'button', name: 'Open pull request' } },
  { name: 'system profile', path: `/repos/${repositoryId}/profile`, primary: { role: 'button', name: 'Save the profile' } },
  { name: 'repository report', path: `/repos/${repositoryId}/reporting`, primary: { role: 'button', name: 'Print or save as PDF' } },
  { name: 'reporting', path: '/reporting', primary: { role: 'button', name: 'Print or save as PDF' } },
  { name: 'shared report', path: sharePath, primary: { role: 'button', name: 'Print or save as PDF' } },
  { name: 'library', path: '/library' },
  { name: 'API tokens', path: '/tokens', primary: { role: 'button', name: 'Make token' } },
  { name: 'admin', path: '/admin' },
  { name: 'admin people', path: '/admin/people' },
  { name: 'code hosts', path: '/admin/code-hosts', primary: { role: 'link', name: 'Continue to create the App' } },
  { name: 'AI providers', path: '/admin/providers', primary: { role: 'button', name: 'Save limits' } },
  { name: 'admin settings', path: '/admin/settings', primary: { role: 'button', name: 'Save banner' } },
]

async function open(page: Page, path: string) {
  const session = await signIn(page)
  repositoryId = (await seedChecklist(session, 'Layout team', 'acme/layout')).repositoryId
  fixId = await seedFix(repositoryId)
  sharePath = await seedShare(session, repositoryId)
  await page.goto(path === '' ? '/' : path)
}

for (const width of WIDTHS) {
  test(`at ${width} pixels no page scrolls sideways, and navigation and the main action are reachable`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await open(page, '/')
    for (const target of pages()) {
      await page.goto(target.path, { waitUntil: 'networkidle' })
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow, `${target.name} at ${width}: the document is ${overflow} pixels wider than the screen`).toBeLessThanOrEqual(0)
      if (target.primary) {
        const action = page.getByRole(target.primary.role, { name: target.primary.name }).first()
        await action.scrollIntoViewIfNeeded()
        const box = (await action.boundingBox())!
        expect(box.x >= 0 && box.x + box.width <= width, `${target.name} at ${width}: the main action is cut off sideways`).toBe(true)
      }
      const menu = page.getByRole('button', { name: 'Menu' })
      if (width < 900) {
        await expect(menu, `${target.name} at ${width}: a menu button`).toBeVisible()
        await menu.click()
        await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Repositories' })).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden()
      } else {
        await expect(menu).toBeHidden()
        await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Repositories' })).toBeVisible()
      }
    }
  })
}

test('on a phone the checklist shows the rule, its category and its status', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await open(page, '/')
  await page.goto(`/repos/${repositoryId}/checklist?q=V-222607`)
  const row = page.getByRole('row').filter({ hasText: 'V-222607' })
  for (const text of ['V-222607', 'CAT I', 'Not reviewed']) {
    const cell = row.getByText(text, { exact: true }).first()
    await expect(cell).toBeVisible()
    const box = (await cell.boundingBox())!
    expect(box.x + box.width, `${text} is cut off`).toBeLessThanOrEqual(360)
  }
})

test.describe('with touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('tapping a strip cell opens its card, which links to the rule', async ({ page }) => {
    await open(page, '/')
    await page.goto(`/repos/${repositoryId}`)
    await page.getByRole('link', { name: 'V-222607, Not reviewed' }).tap()
    const card = page.locator('[data-rule-card]')
    await expect(card).toContainText('SQL Injection')
    await card.getByRole('link', { name: 'Open this rule' }).tap()
    await expect(page).toHaveURL(/checklist\/V-222607$/)
  })

  test('buttons, links in the navigation and form controls are at least 44 pixels to touch', async ({ page }) => {
    await open(page, '/')
    for (const target of pages()) {
      await page.goto(target.path, { waitUntil: 'networkidle' })
      const small = await page.evaluate(() => {
        // The strip's cells are an overview with their own enlarged hit area; rules are opened from the card or the checklist.
        const nodes = [...document.querySelectorAll<HTMLElement>('main button, main a.btn, main input:not([type=hidden]):not([type=checkbox]), main textarea, main [role=combobox], header button, nav a')]
        return nodes
          .filter((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden' })
          .filter((n) => { const r = n.getBoundingClientRect(); return r.height < 43.5 || r.width < 43.5 })
          .map((n) => `${n.tagName.toLowerCase()} "${(n.getAttribute('aria-label') ?? n.textContent ?? '').trim().slice(0, 30)}" ${Math.round(n.getBoundingClientRect().width)}x${Math.round(n.getBoundingClientRect().height)}`)
      })
      expect(small, `${target.name}: touch targets under 44 pixels`).toEqual([])
    }
  })
})

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'
import type { BrowserContext, Page } from '@playwright/test'

const require = createRequire(import.meta.url)
const webVitals = readFileSync(require.resolve('web-vitals').replace(/web-vitals(\.umd)?\.c?js$/, 'web-vitals.iife.js'), 'utf8')

export interface Vitals { LCP?: number; CLS?: number; INP?: number }

/** Injects the web-vitals library into every page of the context and collects what it reports. */
export async function collectVitals(context: BrowserContext): Promise<void> {
  await context.addInitScript(`${webVitals};
    window.__vitals = {};
    for (const name of ['LCP', 'CLS', 'INP']) webVitals['on' + name]((m) => { window.__vitals[name] = m.value }, { reportAllChanges: true });`)
}
export const readVitals = (page: Page): Promise<Vitals> => page.evaluate(() => (window as unknown as { __vitals: Vitals }).__vitals)

/** A mid-range phone on a fast 4G connection: CPU slowed four times, 9 Mbit/s down, 170 ms round trip. */
export async function throttle(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 170, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (9 * 1024 * 1024) / 8 })
}

/** Records every script the page loads and reports their size when gzipped, which is what a first visit downloads. */
export function trackScripts(page: Page): { total: () => Promise<{ bytes: number; largest: string[] }> } {
  const bodies: Promise<{ url: string; size: number }>[] = []
  page.on('response', (r) => {
    if (r.request().resourceType() !== 'script' || !r.ok()) return
    bodies.push(r.body().then((b) => ({ url: new URL(r.url()).pathname, size: gzipSync(b).byteLength })).catch(() => ({ url: r.url(), size: 0 })))
  })
  return {
    async total() {
      const all = await Promise.all(bodies)
      const largest = [...all].sort((a, b) => b.size - a.size).slice(0, 5).map((s) => `${s.url} ${(s.size / 1024).toFixed(1)} KB`)
      return { bytes: all.reduce((n, s) => n + s.size, 0), largest }
    },
  }
}

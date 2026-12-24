import { defineConfig } from '@playwright/test'

/**
 * The smoke test for a deployment that is already running. Unlike the main configuration it starts
 * no server and touches no database: it only reads from SMOKE_URL.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: 'smoke.spec.ts',
  reporter: 'list',
  use: { trace: 'off' },
})

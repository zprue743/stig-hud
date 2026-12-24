import { defineConfig, devices } from '@playwright/test'

/**
 * Journey tests for ASTRA on UDS Core. They run against a deployed bundle, through the tenant
 * gateway and Keycloak, so they need a cluster: `uds run test:all` from the folder above.
 */
export default defineConfig({
  testDir: '.',
  // The tests share one installation and build on each other's data.
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  outputDir: '.playwright/output',
  use: {
    baseURL: process.env.BASE_URL ?? 'https://astra.uds.dev',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})

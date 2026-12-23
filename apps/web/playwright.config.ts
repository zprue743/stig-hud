import { defineConfig } from '@playwright/test'

/**
 * End-to-end tests run against the built server (`pnpm build` first) with the development sign-in
 * and their own database, which `e2e/reset-db.ts` empties before each run.
 */
const port = Number(process.env.E2E_PORT ?? 3998)
const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgres://astra:astra@127.0.0.1:5432/astra_e2e'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: { baseURL: `http://localhost:${port}`, trace: 'off' },
  webServer: {
    command: 'node .output/server/index.mjs',
    url: `http://localhost:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: String(port),
      DATABASE_URL: E2E_DATABASE_URL,
      ASTRA_SECRET: 'e2e-only-secret-e2e-only-secret-0123456789',
      ASTRA_AUTH_MODE: 'dev',
      ASTRA_STIG_SOURCES: 'bundled,upload',
      NUXT_PUBLIC_BASE_URL: `http://localhost:${port}`,
    },
  },
})

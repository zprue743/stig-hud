import { defineConfig } from 'vitest/config'

// Each package keeps its own config (the web app needs the Vue plugin); this lists them, plus the checks on the deployment files.
export default defineConfig({
  test: { projects: ['packages/*', 'apps/*', { test: { name: 'deploy', root: import.meta.dirname, include: ['deploy/test/**/*.test.ts'] } }] },
})

import { defineConfig } from 'vitest/config'

// Each package keeps its own config (the web app needs the Vue plugin); this only lists them.
export default defineConfig({ test: { projects: ['packages/*', 'apps/*'] } })

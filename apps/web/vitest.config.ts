import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue()],
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Database tests share one database, so files run one at a time.
    fileParallelism: false,
    testTimeout: 20_000,
  },
})

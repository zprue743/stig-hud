export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  devtools: { enabled: false },
  modules: ['@ghostvue/nuxt'],
  nitro: { preset: 'node-server' },
  typescript: { strict: true },
})

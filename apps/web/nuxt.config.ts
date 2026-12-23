export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  devtools: { enabled: false },
  modules: ['@ghostvue/nuxt'],
  // @ghostvue/themes ships relative imports without file extensions, which Node cannot load
  // when the server leaves the package external. Bundling it works. See ghostvue_feedback.md.
  build: { transpile: ['@ghostvue/themes'] },
  nitro: { preset: 'node-server' },
  typescript: { strict: true },
})

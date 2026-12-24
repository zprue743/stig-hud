export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  devtools: { enabled: false },
  modules: ['@ghostvue/nuxt'],
  // @ghostvue/themes ships relative imports without file extensions, which Node cannot load
  // when the server leaves the package external. Bundling it works. See ghostvue_feedback.md.
  build: { transpile: ['@ghostvue/themes'] },
  nitro: { preset: 'node-server' },
  typescript: { strict: true },
  // A link's page is fetched when the pointer or focus reaches it, not as soon as it is on screen:
  // a page with many links would otherwise download scripts nobody asked for (the first-load budget).
  experimental: { defaults: { nuxtLink: { prefetchOn: { visibility: false, interaction: true } } } },
})

import { fileURLToPath } from 'node:url'

export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  devtools: { enabled: false },
  modules: ['@ghostvue/nuxt'],
  // @ghostvue/themes ships relative imports without file extensions, which Node cannot load
  // when the server leaves the package external. Bundling it works. See ghostvue_feedback.md.
  build: { transpile: ['@ghostvue/themes'] },
  // The icon files are made by scripts/build-icons.ts.
  app: {
    head: {
      link: [
        { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
        { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml', sizes: 'any' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
        { rel: 'manifest', href: '/site.webmanifest' },
      ],
    },
  },
  nitro: {
    preset: 'node-server',
    // The MCP server as one file, for people who connect a coding agent to this ASTRA (API tokens page).
    publicAssets: [{ dir: fileURLToPath(new URL('../../packages/mcp/dist', import.meta.url)), baseURL: '/downloads', maxAge: 0 }],
  },
  typescript: { strict: true },
  // A link's page is fetched when the pointer or focus reaches it, not as soon as it is on screen:
  // a page with many links would otherwise download scripts nobody asked for (the first-load budget).
  experimental: { defaults: { nuxtLink: { prefetchOn: { visibility: false, interaction: true } } } },
})

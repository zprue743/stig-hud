/** Sends signed-out people to the sign-in page and report readers to Reporting. The API enforces access; this only routes. */
export default defineNuxtRouteMiddleware(async (to) => {
  const { boot, load, reportOnly } = useSession()
  if (!boot.value) await load()
  if (!boot.value?.user) return to.path === '/login' ? undefined : navigateTo('/login')
  if (to.path === '/login') return navigateTo('/')
  if (to.path.startsWith('/admin') && !boot.value.user.isAdmin) return abortNavigation(createError({ statusCode: 404, statusMessage: 'Page not found' }))
  if (reportOnly.value && !to.path.startsWith('/reporting') && !/^\/repos\/[^/]+\/reporting/.test(to.path)) return navigateTo('/reporting')
})

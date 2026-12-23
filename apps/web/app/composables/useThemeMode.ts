import { computed, onMounted, onScopeDispose, ref, type ComputedRef, type Ref } from 'vue'
import { htmlAttrsForMode, parseThemeMode, resolveMode, THEME_COOKIE, type ThemeMode } from '../utils/theme-mode'

/**
 * The light, dark or system choice. It lives in a cookie so the server renders the right mode on
 * the html element and the page never flashes the other theme.
 */
export function useThemeMode(): { mode: Ref<ThemeMode>; resolved: ComputedRef<'light' | 'dark'>; set(mode: ThemeMode): void } {
  const cookie = useCookie<string>(THEME_COOKIE, { maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', path: '/' })
  const mode = useState<ThemeMode>('theme-mode', () => parseThemeMode(cookie.value))
  const systemDark = ref(false)

  const fixed = htmlAttrsForMode('system')
  useHead({
    htmlAttrs: {
      lang: 'en',
      class: fixed.class,
      'data-ghost-theme': fixed['data-ghost-theme'],
      // Unset for "system": the theme then follows prefers-color-scheme in CSS.
      'data-ghost-mode': () => htmlAttrsForMode(mode.value)['data-ghost-mode'] as 'light' | 'dark',
    },
  })

  onMounted(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    systemDark.value = mq.matches
    const onChange = (e: MediaQueryListEvent) => { systemDark.value = e.matches }
    mq.addEventListener('change', onChange)
    onScopeDispose(() => mq.removeEventListener('change', onChange))
  })

  function apply(next: ThemeMode) {
    mode.value = next
    cookie.value = next
  }

  function set(next: ThemeMode) {
    if (next === mode.value) return
    // Cross-fade where the browser supports view transitions and motion is welcome.
    // See ghostvue_feedback.md: GhostVue's startThemeTransition cannot express "follow the system".
    const doc = import.meta.client ? (document as Document & { startViewTransition?: (cb: () => void) => unknown }) : undefined
    const calm = import.meta.client && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (doc?.startViewTransition && !calm) doc.startViewTransition(() => apply(next))
    else apply(next)
  }

  return { mode, resolved: computed(() => resolveMode(mode.value, systemDark.value)), set }
}

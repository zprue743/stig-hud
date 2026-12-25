import { startThemeTransition } from '@ghostvue/themes/components'
import { computed, onMounted, onScopeDispose, ref, type ComputedRef, type Ref } from 'vue'
import { htmlAttrsForMode, parseThemeMode, resolveMode, THEME_COOKIE, type ThemeMode } from '../utils/theme-mode'

/**
 * The light, dark or system choice. It lives in a cookie so the server renders the right mode on
 * the html element and the page never flashes the other theme.
 */
export function useThemeMode(): { mode: Ref<ThemeMode>; resolved: ComputedRef<'light' | 'dark'>; set(mode: ThemeMode): Promise<void> } {
  const cookie = useCookie<string>(THEME_COOKIE, { maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', path: '/' })
  const mode = useState<ThemeMode>('theme-mode', () => parseThemeMode(cookie.value))
  // What the html element shows. It follows the choice once the cross-fade has run.
  const shown = useState<ThemeMode>('theme-mode-shown', () => mode.value)
  const systemDark = ref(false)

  const fixed = htmlAttrsForMode('system')
  useHead({
    htmlAttrs: {
      lang: 'en',
      class: fixed.class,
      'data-ghost-theme': fixed['data-ghost-theme'],
      // Unset for "system": the theme then follows prefers-color-scheme in CSS.
      'data-ghost-mode': () => htmlAttrsForMode(shown.value)['data-ghost-mode'] as 'light' | 'dark',
    },
  })

  onMounted(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    systemDark.value = mq.matches
    const onChange = (e: MediaQueryListEvent) => { systemDark.value = e.matches }
    mq.addEventListener('change', onChange)
    onScopeDispose(() => mq.removeEventListener('change', onChange))
  })

  async function set(next: ThemeMode) {
    if (next === mode.value) return
    mode.value = next
    cookie.value = next
    // Writes the attribute itself, cross-fading where the browser can and motion is welcome.
    await startThemeTransition(document.documentElement, next === 'system' ? null : next)
    shown.value = mode.value
  }

  return { mode, resolved: computed(() => resolveMode(mode.value, systemDark.value)), set }
}

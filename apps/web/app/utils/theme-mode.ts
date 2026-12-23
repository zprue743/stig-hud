export type ThemeMode = 'light' | 'dark' | 'system'
export const THEME_COOKIE = 'theme-mode'

export function parseThemeMode(v: unknown): ThemeMode {
  return v === 'light' || v === 'dark' ? v : 'system'
}

export function resolveMode(mode: ThemeMode, systemPrefersDark: boolean): 'light' | 'dark' {
  return mode === 'system' ? (systemPrefersDark ? 'dark' : 'light') : mode
}

/**
 * Attributes for the html element. `system` sets no mode attribute, because GhostVue themes then
 * follow `prefers-color-scheme` in CSS, so the first paint is right without any script.
 */
export interface ThemeHtmlAttrs {
  class: string
  lang: string
  'data-ghost-theme': string
  'data-ghost-mode'?: 'light' | 'dark'
}

export function htmlAttrsForMode(mode: ThemeMode): ThemeHtmlAttrs {
  const attrs: ThemeHtmlAttrs = { class: 'ghost-theme', 'data-ghost-theme': 'astra', lang: 'en' }
  if (mode !== 'system') attrs['data-ghost-mode'] = mode
  return attrs
}

// Node-only: used by the theme test and by `pnpm --filter @astra/web theme` to write astra.generated.css.
// The app itself only loads the generated sheet and astra.css.
import { defineTheme, type DefineThemeInput } from '@ghostvue/themes/define'

export const astraTheme: DefineThemeInput = {
  name: 'astra',
  primary: '#5e5a1e',
  neutralTint: '#6b6d60',
  roundness: 0.25,
  density: 'compact',
  motionIntensity: 0.6,
  elevation: 'subtle',
  gradient: 'none',
  interactivity: 'none',
  fontFamily: '"Public Sans Variable", "Public Sans", system-ui, sans-serif',
  monoFamily: '"IBM Plex Mono", ui-monospace, monospace',
}

export function buildThemeCss(): string {
  return defineTheme(astraTheme).css
}

// Writes app/theme/astra.generated.css from the theme definition. Run after changing astra.theme.ts
// or upgrading @ghostvue/themes:  pnpm --filter @astra/web theme
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildThemeCss } from '../app/theme/astra.theme.ts'

writeFileSync(path.join(import.meta.dirname, '../app/theme/astra.generated.css'), buildThemeCss())
console.log('Wrote app/theme/astra.generated.css')

import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { htmlAttrsForMode, parseThemeMode, resolveMode } from '../app/utils/theme-mode'
import { buildThemeCss } from '../app/theme/astra.theme'

test('parseThemeMode accepts the three modes and falls back to system', () => {
  expect(parseThemeMode('light')).toBe('light')
  expect(parseThemeMode('dark')).toBe('dark')
  expect(parseThemeMode('system')).toBe('system')
  expect(parseThemeMode(undefined)).toBe('system')
  expect(parseThemeMode('<script>')).toBe('system')
})
test('a light or dark choice is rendered on the html element, system leaves it to the browser', () => {
  expect(htmlAttrsForMode('light')).toMatchObject({ 'data-ghost-theme': 'astra', 'data-ghost-mode': 'light', class: 'ghost-theme' })
  expect(htmlAttrsForMode('dark')['data-ghost-mode']).toBe('dark')
  expect('data-ghost-mode' in htmlAttrsForMode('system')).toBe(false)
})
test('system resolves from the operating system preference', () => {
  expect(resolveMode('system', true)).toBe('dark')
  expect(resolveMode('system', false)).toBe('light')
  expect(resolveMode('light', true)).toBe('light')
})
test('the committed theme sheet matches what the theme definition generates', () => {
  const committed = readFileSync(path.join(import.meta.dirname, '../app/theme/astra.generated.css'), 'utf8')
  expect(committed).toBe(buildThemeCss())
})

function vueFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n)
    return statSync(p).isDirectory() ? vueFiles(p) : p.endsWith('.vue') ? [p] : []
  })
}
test('no component, layout or page contains a literal color', () => {
  const root = path.join(import.meta.dirname, '../app')
  const offenders = ['components', 'pages', 'layouts'].flatMap((d) => vueFiles(path.join(root, d))).filter((f) =>
    /#[0-9a-fA-F]{3,8}\b(?![\w-])|\brgba?\(|\bhsla?\(|\boklch\(/.test(readFileSync(f, 'utf8').replace(/&#\d+;|href="#[^"]*"|to="[^"]*"/g, '')),
  )
  expect(offenders).toEqual([])
})

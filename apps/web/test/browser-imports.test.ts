import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const app = path.resolve(import.meta.dirname, '../app')
const core = path.resolve(import.meta.dirname, '../../../packages/core/src')

test('pages take values only from the browser part of @astra/core', () => {
  const wrong = readdirSync(app, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|vue)$/.test(f))
    .filter((f) => /^import (?!type\b)[^']*?from '@astra\/core'/m.test(readFileSync(path.join(app, f), 'utf8')))
  expect(wrong).toEqual([])
})

test('the browser part of @astra/core loads nothing but its own files', () => {
  const seen = new Set<string>()
  const outside: string[] = []
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    expect(existsSync(file), file).toBe(true)
    for (const [, from] of readFileSync(file, 'utf8').matchAll(/^(?:import|export) (?!type\b).*?from '([^']+)'/gm)) {
      if (from!.startsWith('./')) visit(path.join(core, `${from}.ts`))
      else outside.push(`${path.basename(file)}: ${from}`)
    }
  }
  visit(path.join(core, 'browser.ts'))
  expect(seen.size).toBeGreaterThan(4)
  expect(outside).toEqual([])
})

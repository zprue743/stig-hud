import { expect, test } from 'vitest'
import type { Status } from '../src/index'
test('core exports shared types', () => {
  const s: Status = 'not_a_finding'
  expect(s).toBe('not_a_finding')
})

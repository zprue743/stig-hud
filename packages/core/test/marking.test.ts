import { expect, test } from 'vitest'
import { contrastRatio, MARKING_PRESETS, resolveMarking } from '../src/index'

test('a preset with a caveat', () => {
  expect(resolveMarking({ preset: 'secret', caveat: 'NOFORN' })).toEqual({
    text: 'SECRET//NOFORN', background: '#c8102e', foreground: '#ffffff', position: 'top',
  })
})
test('top secret is orange with black text', () => {
  expect(resolveMarking({ preset: 'top-secret' })).toMatchObject({ text: 'TOP SECRET', background: '#ff8c00', foreground: '#000000' })
})
test('the default is Unclassified at the top', () => {
  expect(resolveMarking({})).toMatchObject({ text: 'UNCLASSIFIED', background: '#007a33', position: 'top' })
})
test('a custom color gets whichever of black or white reads better', () => {
  expect(resolveMarking({ text: 'Exercise', background: '#fce83a' }).foreground).toBe('#000000')
  expect(resolveMarking({ text: 'Exercise', background: '#101010' }).foreground).toBe('#ffffff')
})
test('every preset pair has contrast of at least 4.5', () => {
  for (const p of Object.values(MARKING_PRESETS)) expect(contrastRatio(p.background, p.foreground)).toBeGreaterThanOrEqual(4.5)
})
test('rejects text that is too long and a bad color', () => {
  expect(() => resolveMarking({ text: 'x'.repeat(81) })).toThrow(/80/)
  expect(() => resolveMarking({ text: 'ok', background: 'red' })).toThrow(/hex/)
  expect(() => resolveMarking({ text: 'ok', background: '#fff' })).toThrow(/hex/)
})
test('markup in custom text is returned as plain text', () => {
  expect(resolveMarking({ text: '<b>hi</b>' }).text).toBe('<b>hi</b>')
})
test('position can be set or turned off', () => {
  expect(resolveMarking({ preset: 'cui', position: 'top-bottom' })).toMatchObject({ text: 'CUI', position: 'top-bottom', background: '#502b85' })
  expect(resolveMarking({ position: 'off' }).position).toBe('off')
})

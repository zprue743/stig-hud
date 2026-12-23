import { expect, test } from 'vitest'
import { effectiveMarking, getSettings, updateSettings } from '../server/repos/settings'
import { useTestDb } from './helpers/db'

const db = useTestDb()

test('settings are created with defaults and stay a single row', async () => {
  const a = await getSettings(db())
  const b = await getSettings(db())
  expect(b.id).toBe(a.id)
  expect(a).toMatchObject({ sessionIdleMinutes: 15, reviewIntervalDays: 90, workerCount: 4 })
  expect(a.poamDueDays).toEqual({ high: 30, medium: 90, low: 180 })
})
test('updateSettings changes only what is given', async () => {
  const r = await updateSettings(db(), { sessionIdleMinutes: 30 })
  expect(r.sessionIdleMinutes).toBe(30)
  expect(r.reviewIntervalDays).toBe(90)
})
test('the environment fixes the banner and locks the form', () => {
  expect(effectiveMarking({ preset: 'cui' }, {})).toMatchObject({ locked: false, marking: { text: 'CUI' } })
  const fixed = effectiveMarking({ preset: 'cui' }, { ASTRA_BANNER_TEXT: 'SECRET//REL TO USA', ASTRA_BANNER_COLOR: '#c8102e' })
  expect(fixed).toMatchObject({ locked: true, marking: { text: 'SECRET//REL TO USA', background: '#c8102e', foreground: '#ffffff' } })
})
test('a stored banner that no longer validates falls back to Unclassified', () => {
  expect(effectiveMarking({ text: 'x'.repeat(200) }, {}).marking.text).toBe('UNCLASSIFIED')
})

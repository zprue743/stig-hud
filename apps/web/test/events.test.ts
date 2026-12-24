import { expect, test } from 'vitest'
import { describeEvent, stateLine } from '../app/utils/events'

const ev = (kind: string, payload: Record<string, unknown> = {}, actorName: string | null = 'R. Alvarez', actor = 'u1') => ({ kind, payload, actorName, actor })

test('history lines say who did what in plain words', () => {
  expect(describeEvent(ev('status_changed', { from: 'not_reviewed', to: 'open' }))).toBe('R. Alvarez marked Open')
  expect(describeEvent(ev('status_changed', { from: 'open', to: 'not_reviewed' }))).toBe('R. Alvarez set back to Not reviewed')
  expect(describeEvent(ev('reconfirmed', { to: 'not_a_finding' }))).toBe('R. Alvarez confirmed Not a finding')
  expect(describeEvent(ev('imported', { to: 'not_a_finding', fileName: 'old.ckl' }))).toBe('R. Alvarez imported Not a finding from old.ckl')
  expect(describeEvent(ev('evidence_added', { kind: 'file', label: 'report.pdf' }))).toBe('R. Alvarez attached report.pdf')
  expect(describeEvent(ev('flagged_rereview', { reason: 'review_due' }, null, 'system'))).toBe('Came up for its timed re-review')
  expect(describeEvent(ev('upgraded', { from: 'V6R5', to: 'V6R6', change: 'changed' }))).toBe('Carried to V6R6. The rule changed, so it needs another look')
  expect(describeEvent(ev('upgraded', { to: 'V6R6', change: 'unchanged' }))).toBe('Carried to V6R6')
  expect(describeEvent(ev('upgraded', { to: 'V6R6', change: 'added' }))).toBe('New in V6R6')
  expect(describeEvent(ev('something_new', {}, null, 'system'))).toBe('something new')
})

test('the state line under a strip card says where the rule stands', () => {
  expect(stateLine({ status: 'not_reviewed', needsRereview: false })).toBe('Nobody has reviewed this rule yet.')
  expect(stateLine({ status: 'open', needsRereview: false })).toBe('Marked Open.')
  expect(stateLine({ status: 'not_a_finding', needsRereview: true })).toBe('Marked Not a finding. Needs another look.')
})

test('plans, leadership tags and moved review dates read as plain sentences', () => {
  const e = (kind: string, payload: unknown) => describeEvent({ kind, payload, actorName: 'R. Alvarez', actor: 'u1' })
  expect(e('plan_changed', { scheduledCompletion: '2026-09-30', milestones: 2 })).toBe('R. Alvarez updated the plan: due 2026-09-30')
  expect(e('plan_changed', { scheduledCompletion: null, milestones: 0 })).toBe('R. Alvarez updated the plan')
  expect(e('decision_flag_changed', { needsDecision: true, reason: 'No policy.' })).toBe('R. Alvarez tagged this for a decision from leadership: No policy.')
  expect(e('decision_flag_changed', { needsDecision: false, reason: '' })).toBe('R. Alvarez removed the leadership tag')
  expect(e('review_date_moved', { from: '2027-03-12T12:00:00.000Z', to: '2027-02-12T12:00:00.000Z' })).toBe('R. Alvarez moved the review date earlier, from 2027-03-12 to 2027-02-12')
})

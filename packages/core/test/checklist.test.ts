import { expect, test } from 'vitest'
import { reviewDueAt, reviewState, summarize, validateDecision, type Decision } from '../src/checklist'

const ok: Decision = { status: 'not_a_finding', findingDetails: '', comments: 'Checked with the team.', evidenceCount: 0 }

test('open needs finding details', () => {
  expect(validateDecision({ ...ok, status: 'open', findingDetails: '  ' })).toEqual(['finding_details_required'])
})
test('not applicable needs a comment saying why', () => {
  expect(validateDecision({ ...ok, status: 'not_applicable', comments: '' })).toEqual(['comment_required'])
})
test('not a finding needs evidence or a comment', () => {
  expect(validateDecision({ ...ok, comments: '', evidenceCount: 0 })).toEqual(['evidence_or_comment_required'])
  expect(validateDecision({ ...ok, comments: '', evidenceCount: 1 })).toEqual([])
})
test('a severity override needs a justification', () => {
  expect(validateDecision({ ...ok, severityOverride: 'low', overrideJustification: ' ' })).toEqual(['justification_required'])
  expect(validateDecision({ ...ok, severityOverride: 'low', overrideJustification: 'Internal tool only.' })).toEqual([])
})
test('a valid decision has no errors, and not reviewed needs nothing', () => {
  expect(validateDecision(ok)).toEqual([])
  expect(validateDecision({ status: 'not_reviewed', findingDetails: '', comments: '', evidenceCount: 0 })).toEqual([])
})
test('summarize counts by severity and status', () => {
  const s = summarize([
    { status: 'open', severity: 'high' }, { status: 'open', severity: 'high' },
    { status: 'not_a_finding', severity: 'medium' }, { status: 'not_reviewed', severity: 'low' },
  ])
  expect(s.high).toEqual({ not_reviewed: 0, open: 2, not_a_finding: 0, not_applicable: 0 })
  expect(s.medium.not_a_finding).toBe(1)
  expect(s.low.not_reviewed).toBe(1)
})

const reviewed = new Date('2026-12-23T12:00:00Z')
test('a review is due the interval after it was reviewed, and never when the interval is off', () => {
  expect(reviewDueAt(reviewed, 90)?.toISOString()).toBe('2027-03-23T12:00:00.000Z')
  expect(reviewDueAt(reviewed, null)).toBeNull()
})
test('review state is due soon at 14 days and overdue one second past due', () => {
  const due = new Date('2027-03-23T12:00:00Z')
  expect(reviewState(null, reviewed)).toBe('none')
  expect(reviewState(due, new Date('2027-03-09T11:59:59Z'))).toBe('ok')
  expect(reviewState(due, new Date('2027-03-09T12:00:00Z'))).toBe('due_soon')
  expect(reviewState(due, due)).toBe('due_soon')
  expect(reviewState(due, new Date('2027-03-23T12:00:01Z'))).toBe('overdue')
})

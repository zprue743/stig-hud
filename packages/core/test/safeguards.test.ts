import { describe, expect, it } from 'vitest'
import { isCatI, isDocumentPath, needsCloserLook, offerFor } from '../src/safeguards'
import type { Assessment } from '../src/types'

const code = { path: 'src/server.ts', startLine: 1, endLine: 2, quote: 'x' }
const doc = { path: 'docs/security.md', startLine: 1, endLine: 2, quote: 'x' }
const a = (over: Partial<Assessment> = {}): Assessment => ({ groupId: 'V-1', status: 'not_a_finding', confidence: 'high', rationale: '', findingDetails: '', citations: [code], ...over })
const high = { severity: 'high' as const }
const medium = { severity: 'medium' as const }
const agreed = { ran: true, agreed: true }

describe('offerFor', () => {
  it('offers Not a finding on a CAT I rule only when all three conditions hold', () => {
    expect(offerFor(a(), high, {}, agreed)).toEqual({ kind: 'proposal', status: 'not_a_finding' })
  })

  it('names the condition that is missing', () => {
    expect(offerFor(a({ confidence: 'medium' }), high, {}, agreed)).toEqual({ kind: 'manual_review', reasons: ['not_high_confidence'] })
    expect(offerFor(a({ citations: [doc] }), high, {}, agreed)).toEqual({ kind: 'manual_review', reasons: ['no_verified_code_citation'] })
    expect(offerFor(a({ citations: [] }), high, {}, agreed)).toEqual({ kind: 'manual_review', reasons: ['no_verified_code_citation'] })
    expect(offerFor(a(), high, {}, { ran: false, agreed: false })).toEqual({ kind: 'manual_review', reasons: ['verify_pass_missing'] })
    expect(offerFor(a(), high, {}, { ran: true, agreed: false })).toEqual({ kind: 'manual_review', reasons: ['verify_pass_disagreed'] })
  })

  it('lists every missing condition', () => {
    expect(offerFor(a({ confidence: 'low', citations: [doc] }), high, {}, { ran: false, agreed: false })).toEqual({ kind: 'manual_review', reasons: ['no_verified_code_citation', 'not_high_confidence', 'verify_pass_missing'] })
  })

  it('accepts a code citation alongside a document', () => {
    expect(offerFor(a({ citations: [doc, code] }), high, {}, agreed).kind).toBe('proposal')
  })

  it('treats a rule as CAT I when it is overridden up, and still when it is overridden down', () => {
    expect(offerFor(a({ confidence: 'medium' }), medium, { severityOverride: 'high' }, agreed).kind).toBe('manual_review')
    expect(offerFor(a({ confidence: 'medium' }), high, { severityOverride: 'medium' }, agreed).kind).toBe('manual_review')
    expect(offerFor(a({ confidence: 'medium' }), high, { severityOverride: 'low' }, agreed).kind).toBe('manual_review')
    expect(isCatI(high, { severityOverride: 'low' })).toBe(true)
    expect(isCatI(medium, { severityOverride: null })).toBe(false)
  })

  it('passes Open and Not applicable through on a CAT I rule', () => {
    const none = { ran: false, agreed: false }
    expect(offerFor(a({ status: 'open', confidence: 'low' }), high, {}, none)).toEqual({ kind: 'proposal', status: 'open' })
    expect(offerFor(a({ status: 'not_applicable', confidence: 'medium', citations: [] }), high, {}, none)).toEqual({ kind: 'proposal', status: 'not_applicable' })
  })

  it('passes everything through on CAT II and CAT III rules', () => {
    const none = { ran: false, agreed: false }
    expect(offerFor(a({ confidence: 'low', citations: [doc] }), medium, {}, none)).toEqual({ kind: 'proposal', status: 'not_a_finding' })
    expect(offerFor(a({ confidence: 'low' }), { severity: 'low' }, {}, none)).toEqual({ kind: 'proposal', status: 'not_a_finding' })
  })

  it('refuses to make an offer out of an undetermined result', () => {
    expect(() => offerFor(a({ status: 'undetermined' }), medium, {}, agreed)).toThrow()
  })
})

describe('needsCloserLook', () => {
  it('flags an Open result below high confidence, and nothing else', () => {
    expect(needsCloserLook(a({ status: 'open', confidence: 'medium' }))).toBe(true)
    expect(needsCloserLook(a({ status: 'open', confidence: 'low' }))).toBe(true)
    expect(needsCloserLook(a({ status: 'open', confidence: 'high' }))).toBe(false)
    expect(needsCloserLook(a({ status: 'not_a_finding', confidence: 'low' }))).toBe(false)
  })
})

describe('isDocumentPath', () => {
  it('tells documents from code and configuration', () => {
    for (const p of ['README.md', 'docs/threat-model.md', 'SECURITY.txt', 'docs/plan.pdf', 'notes.rst', 'LICENSE', 'docs/design.docx', 'CHANGELOG']) expect(isDocumentPath(p), p).toBe(true)
    for (const p of ['src/server.ts', 'config/app.yaml', 'Dockerfile', 'docs/examples/app.py', 'pom.xml', 'web.config', '.github/workflows/ci.yml']) expect(isDocumentPath(p), p).toBe(false)
  })
})

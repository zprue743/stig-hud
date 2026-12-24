import { SEVERITIES, STATUSES, reviewState, type Severity, type Status } from '@astra/core'
import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { listItems } from '../../../repos/checklists'
import { pendingProposals } from '../../../repos/proposals'
import { definePolicy } from '../../../utils/access'
import { checklistScope, idParam } from '../../../utils/scope'

const list = <T extends string>(allowed: readonly T[]) =>
  z.string().optional().transform((v) => (v ? v.split(',').filter(Boolean) : [])).pipe(z.array(z.enum(allowed as [T, ...T[]])))
const Query = z.object({
  status: list<Status>(STATUSES),
  severity: list<Severity>(SEVERITIES),
  q: z.string().max(200).optional(),
  /** `flagged` is anything marked for another look; the other two are the timed re-review of manual answers. */
  review: z.enum(['overdue', 'due_soon', 'flagged']).optional(),
  /** `1` keeps only what a scan left for a person: a pending proposal, or a rule flagged for a decision. */
  proposed: z.enum(['1']).optional(),
  /** `true` keeps only rules a scan proposes to turn from Not a finding to Open. */
  regression: z.enum(['true']).optional(),
  /** `YYYY-MM` keeps only answers whose re-review falls in that month. */
  dueMonth: z.string().regex(/^\d{4}-\d{2}$/).optional(),
})

export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  const q = await getValidatedQuery(event, Query.parse)
  await checklistScope(ctx, id)
  const now = new Date()
  const rows = await listItems(ctx.db, id, {
    status: q.status, severity: q.severity, q: q.q, now,
    ...(q.review === 'flagged' ? { needsRereview: true } : q.review ? { review: q.review } : {}),
  })
  const proposed = new Map((await pendingProposals(ctx.db, id)).map((p) => [p.groupId, { id: p.id, status: p.status, confidence: p.confidence, flags: p.flags, regression: p.regression !== null }]))
  return rows.filter((r) => !q.proposed || proposed.has(r.groupId) || r.needsDecision).filter((r) => !q.regression || proposed.get(r.groupId)?.regression)
    .filter((r) => !q.dueMonth || (r.status === 'not_a_finding' && r.reviewDueAt?.toISOString().slice(0, 7) === q.dueMonth)).map((r) => ({ ...r, reviewState: r.status === 'not_a_finding' ? reviewState(r.reviewDueAt, now) : 'none', proposal: proposed.get(r.groupId) ?? null }))
})

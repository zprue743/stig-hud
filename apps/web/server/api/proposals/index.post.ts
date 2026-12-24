import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { MAX_CITATIONS, proposeFromAgent } from '../../repos/agent-proposals'
import { definePolicy } from '../../utils/access'
import { repositoryScope } from '../../utils/scope'

const Citation = z.object({ path: z.string().min(1).max(1000), startLine: z.number().int().min(1), endLine: z.number().int().min(1), quote: z.string().min(1).max(4000) })
const Body = z.object({
  repositoryId: z.uuid(),
  /** A branch, tag or commit. The default branch when left out. */
  ref: z.string().min(1).max(250).optional(),
  assessment: z.object({
    groupId: z.string().regex(/^V-\d+$/),
    status: z.enum(['open', 'not_a_finding', 'not_applicable']),
    confidence: z.enum(['high', 'medium', 'low']),
    rationale: z.string().max(20_000).default(''),
    findingDetails: z.string().max(50_000).default(''),
    citations: z.array(Citation).max(MAX_CITATIONS).default([]),
  }),
})

/**
 * An outside agent proposes a status with citations (spec 12.2). It has the authority of a scan:
 * the citations are verified against the code and a reviewer decides. Nothing here sets a status.
 */
export default definePolicy('scan.run', async (event, ctx) => {
  const body = await readValidatedBody(event, Body.parse)
  await repositoryScope(ctx, body.repositoryId)
  return proposeFromAgent(ctx.db, body, ctx.user.id)
}, { tokenMayWrite: true })

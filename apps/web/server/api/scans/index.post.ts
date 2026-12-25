import { eq } from 'drizzle-orm'
import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { repositories } from '../../db/schema'
import { activeAgentScan, activeChecklist, hasCompletedScan, startScan } from '../../repos/scans'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { ConflictError } from '../../utils/errors'
import { getSettings } from '../../repos/settings'
import { repositoryScope } from '../../utils/scope'

const Body = z.object({
  repositoryId: z.uuid(),
  /** A branch, tag or commit. Leave out for the default branch. */
  ref: z.string().trim().max(250).optional(),
  /** Everything, what changed since the last completed scan, or a list of rule group IDs. */
  scope: z.union([z.enum(['full', 'changed']), z.array(z.string().regex(/^V-\d+$/)).min(1).max(400)]),
  depth: z.enum(['standard', 'deep']).default('standard'),
  tokenBudget: z.number().int().min(10_000).max(50_000_000).optional(),
  /** What the coding agent calls itself. Used only when the request carries an API token. */
  agent: z.string().trim().min(1).max(60).optional(),
})

/** Queues a scan. A scan only ever makes proposals; it changes no status. */
export default definePolicy('scan.run', async (event, ctx) => {
  const b = await readValidatedBody(event, Body.parse)
  const teamId = await repositoryScope(ctx, b.repositoryId)
  const [repo] = await ctx.db.select({ defaultBranch: repositories.defaultBranch }).from(repositories).where(eq(repositories.id, b.repositoryId))
  if (ctx.token) {
    // An agent that repeats itself must not pay twice, or slip into a full scan it did not ask for.
    const running = await activeAgentScan(ctx.db, b.repositoryId, ctx.token.id)
    if (running) throw new ConflictError(`A scan this token started here has not finished yet (${running}). Follow or stop that one first.`, { scanId: running })
    const checklist = b.scope === 'changed' ? await activeChecklist(ctx.db, b.repositoryId) : null
    if (checklist && !(await hasCompletedScan(ctx.db, checklist.id))) throw new ConflictError('No completed scan to compare with yet, so there is no telling what changed. Scan every rule, or name the rules to scan.')
  }
  // The installation's budget for one scan is a ceiling for everyone but an admin: a reviewer may ask for less, never more.
  const ceiling = (await getSettings(ctx.db)).defaultTokenBudget
  const tokenBudget = b.tokenBudget === undefined ? undefined : ctx.user.isAdmin ? b.tokenBudget : Math.min(b.tokenBudget, ceiling)
  const id = await startScan(ctx.db, { repositoryId: b.repositoryId, ref: b.ref || repo!.defaultBranch, scope: b.scope, depth: b.depth, trigger: 'manual', tokenBudget, ...(ctx.token ? { agent: { name: b.agent ?? ctx.token.name, tokenId: ctx.token.id } } : {}) }, ctx.user.id)
  await audit(ctx.db, ctx.user.id, 'scan.started', id, { repositoryId: b.repositoryId, scope: Array.isArray(b.scope) ? `${b.scope.length} rule(s)` : b.scope, depth: b.depth, ...(ctx.token ? { token: ctx.token.name } : {}) }, teamId)
  return { id }
}, { tokenMayWrite: 'start_scans' })

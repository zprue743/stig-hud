import { createHash, randomBytes } from 'node:crypto'
import { readValidatedBody } from 'h3'
import { reportShares } from '../../db/schema'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { BadRequestError } from '../../utils/errors'
import { ReportQuery, reportFor } from '../../utils/report-request'

export const shareHash = (token: string) => createHash('sha256').update(token).digest('hex')

/**
 * Freezes the report as it reads now behind a link (spec 8B). The link is not a way around access:
 * opening it needs sign-in and sight of every team the report covers.
 */
export default definePolicy('report.read', async (event, ctx) => {
  const q = await readValidatedBody(event, (b) => ReportQuery.parse(b ?? {}))
  const { report, headline, teamIds, scope } = await reportFor(ctx, q)
  if (!teamIds.length) throw new BadRequestError('There is nothing to share yet.')
  const token = randomBytes(32).toString('base64url')
  const [row] = await ctx.db.insert(reportShares).values({ tokenHash: shareHash(token), teamIds, scope, data: { report, headline }, createdBy: ctx.user.id }).returning({ id: reportShares.id })
  await audit(ctx.db, ctx.user.id, 'report.shared', row!.id, { scope, teams: teamIds.length }, teamIds.length === 1 ? teamIds[0]! : null)
  return { path: `/reporting/shared/${token}` }
})

import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { getRouterParam } from 'h3'
import { reportShares, users } from '../../../db/schema'
import { definePolicy } from '../../../utils/access'
import { NotFoundError } from '../../../utils/errors'

/** A link older than this no longer opens: a frozen report that old misleads more than it informs. */
const MAX_AGE_MS = 365 * 86_400_000

/** A frozen report. A wrong link, an expired one and one for a team the reader cannot see all answer 404. */
export default definePolicy('report.read', async (event, ctx) => {
  const token = getRouterParam(event, 'token') ?? ''
  if (!/^[A-Za-z0-9_-]{30,100}$/.test(token)) throw new NotFoundError()
  const [row] = await ctx.db.select({ share: reportShares, name: users.name }).from(reportShares).leftJoin(users, eq(users.id, reportShares.createdBy))
    .where(eq(reportShares.tokenHash, createHash('sha256').update(token).digest('hex')))
  if (!row || Date.now() - row.share.createdAt.getTime() > MAX_AGE_MS) throw new NotFoundError()
  for (const teamId of row.share.teamIds) ctx.requireTeam(teamId)
  const data = row.share.data as { report: unknown; headline: unknown }
  return { report: data.report, headline: data.headline, scope: row.share.scope, createdAt: row.share.createdAt, createdByName: row.name }
})

import { headline } from '@astra/core'
import { and, eq, inArray } from 'drizzle-orm'
import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { repositories } from '../../db/schema'
import { buildReport } from '../../repos/reports'
import { definePolicy } from '../../utils/access'
import { repositoryScope } from '../../utils/scope'

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Query = z.object({ repositoryId: z.uuid().optional(), teamId: z.uuid().optional(), from: Day.optional(), to: Day.optional() })

/**
 * The leadership report (spec 8B) for one repository, one team, or everything the person can see.
 * It carries counts, rule IDs and titles only: no finding details, citations or model notes, so a
 * report reader gets the same answer as anyone else.
 */
export default definePolicy('report.read', async (event, ctx) => {
  const q = await getValidatedQuery(event, Query.parse)
  let repositoryIds: string[]
  if (q.repositoryId) {
    await repositoryScope(ctx, q.repositoryId)
    repositoryIds = [q.repositoryId]
  } else {
    if (q.teamId) ctx.requireTeam(q.teamId)
    const teamIds = q.teamId ? [q.teamId] : ctx.teamIds()
    repositoryIds = teamIds.length ? (await ctx.db.select({ id: repositories.id }).from(repositories).where(and(inArray(repositories.teamId, teamIds), q.teamId ? eq(repositories.teamId, q.teamId) : undefined))).map((r) => r.id) : []
  }
  const now = new Date()
  const to = q.to ?? now.toISOString().slice(0, 10)
  const from = q.from && q.from <= to ? q.from : `${to.slice(0, 4)}-01-01`
  const report = await buildReport(ctx.db, { repositoryIds }, { from, to }, now)
  return { report, headline: headline(report) }
})

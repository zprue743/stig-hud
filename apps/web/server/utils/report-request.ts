import { headline } from '@astra/core'
import { and, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { repositories, teams } from '../db/schema'
import { buildReport } from '../repos/reports'
import type { PolicyContext } from './access'
import { BadRequestError } from './errors'
import { repositoryScope } from './scope'

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d, 'Not a date.')
const MAX_DAYS = 5 * 366
export const ReportQuery = z.object({ repositoryId: z.uuid().optional(), teamId: z.uuid().optional(), from: Day.optional(), to: Day.optional() })

/**
 * Builds the leadership report (spec 8B) for one repository, one team, or everything the caller can
 * see, after checking they may see it. Also says which teams it covers and what to call its scope.
 */
export async function reportFor(ctx: PolicyContext, q: z.infer<typeof ReportQuery>) {
  let rows: { id: string; teamId: string; fullPath: string }[]
  let scope: string
  const cols = { id: repositories.id, teamId: repositories.teamId, fullPath: repositories.fullPath }
  if (q.repositoryId) {
    await repositoryScope(ctx, q.repositoryId)
    rows = await ctx.db.select(cols).from(repositories).where(eq(repositories.id, q.repositoryId))
    scope = rows[0]?.fullPath ?? ''
  } else {
    if (q.teamId) ctx.requireTeam(q.teamId)
    const teamIds = q.teamId ? [q.teamId] : ctx.teamIds()
    rows = teamIds.length ? await ctx.db.select(cols).from(repositories).where(and(inArray(repositories.teamId, teamIds), q.teamId ? eq(repositories.teamId, q.teamId) : undefined)) : []
    const covered = [...new Set(rows.map((r) => r.teamId))]
    const names = covered.length ? await ctx.db.select({ name: teams.name }).from(teams).where(inArray(teams.id, covered)) : []
    scope = q.teamId || names.length === 1 ? `All repositories of ${names[0]?.name ?? 'the team'}` : `All repositories of ${names.length} teams`
  }
  const now = new Date()
  const to = q.to ?? now.toISOString().slice(0, 10)
  const from = q.from && q.from <= to ? q.from : `${to.slice(0, 4)}-01-01`
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS) throw new BadRequestError('A report covers at most five years. Choose a shorter period.')
  const report = await buildReport(ctx.db, { repositoryIds: rows.map((r) => r.id) }, { from, to }, now)
  return { report, headline: headline(report), teamIds: [...new Set(rows.map((r) => r.teamId))], scope }
}

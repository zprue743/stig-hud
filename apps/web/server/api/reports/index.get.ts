import { getValidatedQuery } from 'h3'
import { definePolicy } from '../../utils/access'
import { ReportQuery, reportFor } from '../../utils/report-request'

/**
 * The leadership report (spec 8B) for one repository, one team, or everything the person can see.
 * It carries counts, rule IDs and titles only: no finding details, citations or model notes, so a
 * report reader gets the same answer as anyone else.
 */
export default definePolicy('report.read', async (event, ctx) => {
  const { report, headline } = await reportFor(ctx, await getValidatedQuery(event, ReportQuery.parse))
  return { report, headline }
})

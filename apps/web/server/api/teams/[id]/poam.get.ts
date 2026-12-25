import { setResponseHeaders } from 'h3'
import { teamPoam } from '../../../repos/poam'
import { effectiveMarking, getSettings } from '../../../repos/settings'
import { definePolicy } from '../../../utils/access'
import { attachment } from '../../../utils/attachment'
import { idParam } from '../../../utils/scope'
import { audit } from '../../../utils/audit'
import type { MarkingInput } from '@astra/core'

/** One POA&M workbook for a team: a combined sheet and a sheet per repository. Only this team's repositories are read. */
export default definePolicy('poam.export', async (event, ctx) => {
  const id = idParam(event)
  ctx.requireTeam(id)
  const { marking } = effectiveMarking((await getSettings(ctx.db)).marking as MarkingInput)
  const file = await teamPoam(ctx.db, id, marking)
  await audit(ctx.db, ctx.user.id, 'poam.exported', file.fileName, { format: 'xlsx', teamId: id, rows: file.rows }, id)
  setResponseHeaders(event, { 'content-type': file.contentType, 'content-disposition': attachment(file.fileName), 'cache-control': 'no-store' })
  return Buffer.from(file.body as Uint8Array)
})

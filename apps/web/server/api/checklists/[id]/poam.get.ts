import { getValidatedQuery, setResponseHeaders } from 'h3'
import { z } from 'zod'
import { checklistPoam } from '../../../repos/poam'
import { effectiveMarking, getSettings } from '../../../repos/settings'
import { definePolicy } from '../../../utils/access'
import { attachment } from '../../../utils/attachment'
import { audit } from '../../../utils/audit'
import { checklistScope, idParam } from '../../../utils/scope'
import type { MarkingInput } from '@astra/core'

const Query = z.object({ format: z.enum(['xlsx', 'csv']).default('xlsx') })

/** Downloads the Plan of Action and Milestones for one checklist: one row per Open item. Every download is in the audit log. */
export default definePolicy('poam.export', async (event, ctx) => {
  const id = idParam(event)
  const { format } = await getValidatedQuery(event, Query.parse)
  const { teamId } = await checklistScope(ctx, id)
  const { marking } = effectiveMarking((await getSettings(ctx.db)).marking as MarkingInput)
  const file = await checklistPoam(ctx.db, id, format, marking)
  await audit(ctx.db, ctx.user.id, 'poam.exported', file.fileName, { format, checklistId: id, rows: file.rows }, teamId)
  setResponseHeaders(event, { 'content-type': file.contentType, 'content-disposition': attachment(file.fileName), 'cache-control': 'no-store' })
  return typeof file.body === 'string' ? file.body : Buffer.from(file.body)
})

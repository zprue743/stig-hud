import { getValidatedQuery, setResponseHeaders } from 'h3'
import { z } from 'zod'
import { exportChecklist } from '../../../repos/interchange'
import { definePolicy } from '../../../utils/access'
import { attachment } from '../../../utils/attachment'
import { audit } from '../../../utils/audit'
import { checklistScope, idParam } from '../../../utils/scope'

const Query = z.object({ format: z.enum(['cklb', 'ckl', 'csv']) })

/** Downloads the checklist. Every export is written to the audit log. */
export default definePolicy('checklist.export', async (event, ctx) => {
  const id = idParam(event)
  const { format } = await getValidatedQuery(event, Query.parse)
  const { teamId } = await checklistScope(ctx, id)
  const file = await exportChecklist(ctx.db, id, format)
  await audit(ctx.db, ctx.user.id, 'checklist.exported', file.fileName, { format, checklistId: id }, teamId)
  setResponseHeaders(event, {
    'content-type': file.contentType,
    'content-disposition': attachment(file.fileName),
    'cache-control': 'no-store',
  })
  return file.body
})

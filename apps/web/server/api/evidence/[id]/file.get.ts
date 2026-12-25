import { eq } from 'drizzle-orm'
import { setResponseHeaders } from 'h3'
import { evidence } from '../../../db/schema'
import { definePolicy } from '../../../utils/access'
import { attachment } from '../../../utils/attachment'
import { NotFoundError } from '../../../utils/errors'
import { evidenceScope, idParam } from '../../../utils/scope'

/** Downloads an uploaded evidence file. Always as an attachment, never rendered by the browser. */
export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await evidenceScope(ctx, id)
  const [row] = await ctx.db.select({ fileName: evidence.fileName, fileBytes: evidence.fileBytes }).from(evidence).where(eq(evidence.id, id))
  if (!row?.fileBytes || !row.fileName) throw new NotFoundError('That evidence has no file.')
  setResponseHeaders(event, {
    'content-type': 'application/octet-stream',
    'content-disposition': attachment(row.fileName),
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  })
  return row.fileBytes
})

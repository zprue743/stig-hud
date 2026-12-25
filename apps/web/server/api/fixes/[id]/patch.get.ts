import { setResponseHeaders } from 'h3'
import { fixPatch } from '../../../repos/fixes'
import { definePolicy } from '../../../utils/access'
import { attachment } from '../../../utils/attachment'
import { fixScope, idParam } from '../../../utils/scope'

/** The drafted change as a patch file, to apply in a checkout with `git apply`. */
export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await fixScope(ctx, id)
  const patch = await fixPatch(ctx.db, id)
  setResponseHeaders(event, { 'content-type': 'text/x-diff; charset=utf-8', 'content-disposition': attachment(patch.name), 'cache-control': 'no-store' })
  return patch.text
})

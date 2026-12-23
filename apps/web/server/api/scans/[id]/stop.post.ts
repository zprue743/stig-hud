import { stopScan } from '../../../repos/scans'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { idParam, scanScope } from '../../../utils/scope'

/** Stops a queued or running scan. What it has already assessed is still turned into proposals. */
export default definePolicy('scan.run', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await scanScope(ctx, id)
  await stopScan(ctx.db, id)
  await audit(ctx.db, ctx.user.id, 'scan.stopped', id, {}, teamId)
  return { ok: true }
})

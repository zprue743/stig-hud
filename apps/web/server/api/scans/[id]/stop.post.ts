import { getScan, stopScan } from '../../../repos/scans'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { ForbiddenError } from '../../../utils/errors'
import { idParam, scanScope } from '../../../utils/scope'

/** Stops a queued or running scan. What it has already assessed is still turned into proposals. */
export default definePolicy('scan.run', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await scanScope(ctx, id)
  if (ctx.token && (await getScan(ctx.db, id))?.agentTokenId !== ctx.token.id) throw new ForbiddenError('An API token can stop only a scan it started.')
  await stopScan(ctx.db, id)
  await audit(ctx.db, ctx.user.id, 'scan.stopped', id, {}, teamId)
  return { ok: true }
}, { tokenMayWrite: 'start_scans' })

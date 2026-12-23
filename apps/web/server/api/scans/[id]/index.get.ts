import { scanView } from '../../../repos/scans'
import { definePolicy } from '../../../utils/access'
import { idParam, scanScope } from '../../../utils/scope'

export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await scanScope(ctx, id)
  return scanView(ctx.db, id)
})

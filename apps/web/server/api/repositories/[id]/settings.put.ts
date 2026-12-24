import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { saveRepositorySettings } from '../../../repos/triggers'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { idParam, repositoryScope } from '../../../utils/scope'

const Body = z.strictObject({ scanOnPush: z.boolean(), scanOnPr: z.boolean(), weeklyScan: z.boolean(), recordInRepo: z.boolean() })

/** A team lead chooses what starts a scan. Scans started this way spend tokens nobody pressed a button for, so all are off until chosen. */
export default definePolicy('team.manage', async (event, ctx) => {
  const id = idParam(event)
  const teamId = await repositoryScope(ctx, id)
  const b = await readValidatedBody(event, Body.parse)
  const saved = await saveRepositorySettings(ctx.db, id, b)
  await audit(ctx.db, ctx.user.id, 'repository.settings', id, { ...b, webhook: saved.webhook }, teamId)
  return saved
})

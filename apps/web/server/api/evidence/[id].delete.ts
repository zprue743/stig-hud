import { removeEvidence } from '../../repos/checklists'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { evidenceScope, idParam } from '../../utils/scope'

/** Removes a link, a note or a file that a person attached to an item. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  const { teamId, itemId } = await evidenceScope(ctx, id)
  const { kind, label } = await removeEvidence(ctx.db, id, ctx.user.id)
  await audit(ctx.db, ctx.user.id, 'evidence.removed', itemId, { kind, label }, teamId)
  return { ok: true }
})

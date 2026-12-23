import { FACTS } from '@astra/ai'
import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { saveProfile } from '../../../repos/profiles'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { idParam, repositoryScope } from '../../../utils/scope'

const Fact = z.strictObject({ value: z.enum(['yes', 'no', 'unknown']), locked: z.boolean() })
const Body = z.object({ notes: z.string().max(20_000), facts: z.partialRecord(z.enum(FACTS), Fact) })

/** A reviewer edits the system profile. A locked fact is never changed by a scan. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  const teamId = await repositoryScope(ctx, id)
  const b = await readValidatedBody(event, Body.parse)
  const saved = await saveProfile(ctx.db, id, b, ctx.user.id)
  await audit(ctx.db, ctx.user.id, 'profile.updated', id, { locked: FACTS.filter((f) => saved.facts[f].locked) }, teamId)
  return saved
})

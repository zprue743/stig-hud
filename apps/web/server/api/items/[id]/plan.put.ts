import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { savePlan } from '../../../repos/poam'
import { definePolicy } from '../../../utils/access'
import { actorIn, idParam, itemScope } from '../../../utils/scope'

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Not a date.')
const Body = z.object({
  scheduledCompletion: Day.nullable(),
  milestones: z.array(z.object({ text: z.string().trim().min(1).max(500), due: Day.or(z.literal('')) })).max(20).default([]),
  mitigations: z.string().trim().max(5_000).default(''),
  resources: z.string().trim().max(2_000).default(''),
  pointOfContact: z.string().trim().max(300).default(''),
})

/** The POA&M fields of an Open item that a scan cannot know: when it will be done, the steps, and who owns it. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await itemScope(ctx, id)
  const plan = await readValidatedBody(event, Body.parse)
  await savePlan(ctx.db, id, plan, actorIn(ctx, teamId))
  return { ok: true }
})

import { SEVERITIES, STATUSES } from '@astra/core'
import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { decideItem, getItem } from '../../../repos/checklists'
import { definePolicy } from '../../../utils/access'
import { actorIn, idParam, itemScope } from '../../../utils/scope'
import { ConflictError } from '../../../utils/errors'

const Body = z.object({
  status: z.enum(STATUSES as [string, ...string[]]),
  findingDetails: z.string().max(50_000).default(''),
  comments: z.string().max(50_000).default(''),
  severityOverride: z.enum(SEVERITIES as [string, ...string[]]).nullable().optional(),
  overrideJustification: z.string().max(10_000).optional(),
  /** Days until a hand-set Not a finding comes up again; null turns it off for this item. Leave out for the default. */
  reviewIntervalDays: z.number().int().min(1).max(730).nullable().optional(),
  expectedVersion: z.number().int().optional(),
})

/** A person sets an item's status and text. The only way a status changes. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await itemScope(ctx, id)
  const b = await readValidatedBody(event, Body.parse)
  try {
    await decideItem(ctx.db, id, actorIn(ctx, teamId), {
    status: b.status as (typeof STATUSES)[number], findingDetails: b.findingDetails, comments: b.comments,
    severityOverride: (b.severityOverride ?? null) as (typeof SEVERITIES)[number] | null, overrideJustification: b.overrideJustification,
  }, {
    ...(b.reviewIntervalDays !== undefined ? { reviewIntervalDays: b.reviewIntervalDays } : {}),
    ...(b.expectedVersion !== undefined ? { expectedVersion: b.expectedVersion } : {}),
    })
  } catch (e) {
    // Someone else saved first: answer with the item as it now stands, so the page can show it.
    if (e instanceof ConflictError && b.expectedVersion !== undefined) throw new ConflictError(e.message, { item: await getItem(ctx.db, id) })
    throw e
  }
  return { ok: true }
})

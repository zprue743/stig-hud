import { reviewState } from '@astra/core'
import { defaultReviewInterval, getItem } from '../../../repos/checklists'
import { pendingForItem } from '../../../repos/proposals'
import { definePolicy } from '../../../utils/access'
import { idParam, itemScope } from '../../../utils/scope'

export default definePolicy('team.read', async (event, ctx) => {
  const id = idParam(event)
  await itemScope(ctx, id)
  const item = await getItem(ctx.db, id)
  return {
    ...item,
    reviewState: item.status === 'not_a_finding' ? reviewState(item.reviewDueAt, new Date()) : 'none',
    defaultReviewIntervalDays: await defaultReviewInterval(ctx.db, id),
    proposal: await pendingForItem(ctx.db, id),
  }
})

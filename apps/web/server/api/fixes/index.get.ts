import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { listFixes, requestNameOf } from '../../repos/fixes'
import { definePolicy } from '../../utils/access'
import { repositoryScope } from '../../utils/scope'

const Query = z.object({ repositoryId: z.uuid(), groupId: z.string().regex(/^V-\d+$/).optional() })

/** A repository's drafted fixes, newest first, or one rule's; and what the code host calls a request. */
export default definePolicy('team.read', async (event, ctx) => {
  const q = await getValidatedQuery(event, Query.parse)
  await repositoryScope(ctx, q.repositoryId)
  const [requestName, fixes] = await Promise.all([requestNameOf(ctx.db, q.repositoryId), listFixes(ctx.db, q.repositoryId, q.groupId)])
  return { requestName, fixes }
})

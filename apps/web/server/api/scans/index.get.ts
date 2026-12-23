import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { listScans } from '../../repos/scans'
import { definePolicy } from '../../utils/access'
import { repositoryScope } from '../../utils/scope'

const Query = z.object({ repositoryId: z.uuid() })

/** A repository's scans, newest first. */
export default definePolicy('team.read', async (event, ctx) => {
  const q = await getValidatedQuery(event, Query.parse)
  await repositoryScope(ctx, q.repositoryId)
  return listScans(ctx.db, q.repositoryId)
})

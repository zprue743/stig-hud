import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { scanOptions } from '../../repos/scans'
import { definePolicy } from '../../utils/access'
import { repositoryScope } from '../../utils/scope'

const Query = z.object({ repositoryId: z.uuid() })

/** What the new-scan form shows before anything is sent: the models that will receive code and the rules a scan can assess. */
export default definePolicy('team.read', async (event, ctx) => {
  const q = await getValidatedQuery(event, Query.parse)
  await repositoryScope(ctx, q.repositoryId)
  return scanOptions(ctx.db, q.repositoryId)
})

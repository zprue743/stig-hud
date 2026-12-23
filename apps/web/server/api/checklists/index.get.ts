import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { listChecklists } from '../../repos/checklists'
import { definePolicy } from '../../utils/access'
import { repositoryScope } from '../../utils/scope'

const Query = z.object({ repositoryId: z.uuid() })

/** A repository's checklists, newest first: the active one and the archived ones before each upgrade. */
export default definePolicy('team.read', async (event, ctx) => {
  const { repositoryId } = await getValidatedQuery(event, Query.parse)
  await repositoryScope(ctx, repositoryId)
  return listChecklists(ctx.db, repositoryId)
})

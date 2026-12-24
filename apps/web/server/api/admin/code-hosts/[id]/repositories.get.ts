import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { REPOSITORY_LIST_LIMIT } from '../../../../codehost/types'
import { reachableRepositories } from '../../../../repos/codehosts'
import { definePolicy } from '../../../../utils/access'
import { idParam } from '../../../../utils/scope'

const Query = z.object({ q: z.string().trim().max(200).optional() })

/** The repositories this connection can reach, for the picker. */
export default definePolicy('installation.manage', async (event, { db }) => {
  const { q } = await getValidatedQuery(event, Query.parse)
  const repositories = await reachableRepositories(db, idParam(event), q)
  return { repositories, truncated: repositories.length >= REPOSITORY_LIST_LIMIT }
})

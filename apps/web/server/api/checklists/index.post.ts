import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { createChecklist } from '../../repos/checklists'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { repositoryScope } from '../../utils/scope'

const Body = z.object({ repositoryId: z.uuid(), versionId: z.uuid() })

/** Starts an empty checklist for a repository on one STIG release. */
export default definePolicy('checklist.import', async (event, ctx) => {
  const body = await readValidatedBody(event, Body.parse)
  const teamId = await repositoryScope(ctx, body.repositoryId)
  const id = await createChecklist(ctx.db, body.repositoryId, body.versionId)
  await audit(ctx.db, ctx.user.id, 'checklist.created', id, { repositoryId: body.repositoryId, versionId: body.versionId }, teamId)
  return { id }
})

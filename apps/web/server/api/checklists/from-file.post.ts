import { createError } from 'h3'
import { z } from 'zod'
import { createChecklistFromFile } from '../../repos/interchange'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { MAX_CHECKLIST_FILE_BYTES, readUpload, repositoryScope } from '../../utils/scope'

/** Starts a repository's checklist from an existing CKL or CKLB file. */
export default definePolicy('checklist.import', async (event, ctx) => {
  const up = await readUpload(event, MAX_CHECKLIST_FILE_BYTES, '25 MB')
  const repositoryId = z.uuid().safeParse(up.fields.repositoryId)
  if (!repositoryId.success) throw createError({ statusCode: 400, statusMessage: 'Say which repository the checklist is for.' })
  const teamId = await repositoryScope(ctx, repositoryId.data)
  const result = await createChecklistFromFile(ctx.db, repositoryId.data, up.data.toString('utf8'), up.fileName, ctx.user.id)
  await audit(ctx.db, ctx.user.id, 'checklist.imported', result.checklistId, {
    file: up.fileName, repositoryId: repositoryId.data, matched: result.matched, unmatched: result.unmatched.length, created: true,
  }, teamId)
  return result
})

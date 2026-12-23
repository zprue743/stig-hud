import { createError } from 'h3'
import { z } from 'zod'
import { applyChecklistImport } from '../../../repos/interchange'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { MAX_CHECKLIST_FILE_BYTES, checklistScope, idParam, readUpload } from '../../../utils/scope'

const GroupIds = z.array(z.string().max(40)).max(5000)

/** Applies the file's answers for the rules the person confirmed in the preview, and no others. */
export default definePolicy('checklist.import', async (event, ctx) => {
  const id = idParam(event)
  const { teamId } = await checklistScope(ctx, id)
  const up = await readUpload(event, MAX_CHECKLIST_FILE_BYTES, '25 MB')
  let groupIds: string[]
  try {
    groupIds = GroupIds.parse(JSON.parse(up.fields.groupIds ?? ''))
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'Say which rules to apply.' })
  }
  const applied = await applyChecklistImport(ctx.db, id, up.data.toString('utf8'), up.fileName, groupIds, ctx.user.id)
  await audit(ctx.db, ctx.user.id, 'checklist.imported', id, { file: up.fileName, applied }, teamId)
  return { applied }
})

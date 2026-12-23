import { previewChecklistImport } from '../../../repos/interchange'
import { definePolicy } from '../../../utils/access'
import { MAX_CHECKLIST_FILE_BYTES, checklistScope, idParam, readUpload } from '../../../utils/scope'

/** Shows what a CKL or CKLB would change. Changes nothing. */
export default definePolicy('checklist.import', async (event, ctx) => {
  const id = idParam(event)
  await checklistScope(ctx, id)
  const up = await readUpload(event, MAX_CHECKLIST_FILE_BYTES, '25 MB')
  return { fileName: up.fileName, ...(await previewChecklistImport(ctx.db, id, up.data.toString('utf8'))) }
})

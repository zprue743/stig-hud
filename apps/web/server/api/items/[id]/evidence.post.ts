import { getRequestHeader, readValidatedBody } from 'h3'
import { z } from 'zod'
import { addEvidence } from '../../../repos/checklists'
import { definePolicy } from '../../../utils/access'
import { MAX_EVIDENCE_FILE_BYTES, idParam, itemScope, readUpload } from '../../../utils/scope'

const httpUrl = z.url().max(2000).refine((u) => /^https?:\/\//i.test(u), 'Use an http or https link.')
const Body = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('link'), url: httpUrl, note: z.string().max(2000).optional() }),
  z.object({ kind: z.literal('note'), note: z.string().trim().min(1).max(10_000) }),
])

/** Adds a link, a note or a file (up to 10 MB) to an item. Code citations come only from scans. */
export default definePolicy('item.decide', async (event, ctx) => {
  const id = idParam(event)
  await itemScope(ctx, id)
  if ((getRequestHeader(event, 'content-type') ?? '').startsWith('multipart/form-data')) {
    const up = await readUpload(event, MAX_EVIDENCE_FILE_BYTES, '10 MB')
    const note = up.fields.note?.trim().slice(0, 2000)
    return { id: await addEvidence(ctx.db, id, { kind: 'file', fileName: up.fileName, fileBytes: up.data, ...(note ? { note } : {}) }, ctx.user.id) }
  }
  const body = await readValidatedBody(event, Body.parse)
  return { id: await addEvidence(ctx.db, id, body, ctx.user.id) }
})

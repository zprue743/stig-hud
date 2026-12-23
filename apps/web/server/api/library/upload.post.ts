import { StigZipError, XccdfError } from '@astra/core'
import { createError, readMultipartFormData } from 'h3'
import { importBenchmark, slugForTitle } from '../../repos/catalog'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { ForbiddenError } from '../../utils/errors'
import { enabledSources } from '../../utils/stig-sources'
import { MAX_STIG_UPLOAD_BYTES, readStigUpload, slugify } from '../../utils/upload'

export default definePolicy('installation.manage', async (event, { db, user }) => {
  if (!enabledSources().includes('upload')) throw new ForbiddenError('Uploading STIG files is turned off on this installation.')
  const parts = (await readMultipartFormData(event)) ?? []
  const file = parts.find((p) => p.name === 'file' && p.filename)
  if (!file) throw createError({ statusCode: 400, statusMessage: 'Choose a .zip or .xml file to upload.' })
  if (file.data.byteLength > MAX_STIG_UPLOAD_BYTES) throw createError({ statusCode: 413, statusMessage: 'The file is larger than 20 MB.' })
  try {
    const { xccdf, parsed } = await readStigUpload(file.filename!, new Uint8Array(file.data))
    const given = parts.find((p) => p.name === 'slug')?.data.toString('utf8').trim()
    const slug = given ? slugify(given) : ((await slugForTitle(db, parsed.title)) ?? slugify(parsed.title))
    const r = await importBenchmark(db, { slug, parsed, xccdf, source: 'upload' })
    if (r.created) await audit(db, user.id, 'library.uploaded', slug, { version: parsed.version, release: parsed.release, file: file.filename })
    return { ...r, slug, version: parsed.version, release: parsed.release, ruleCount: parsed.rules.length }
  } catch (e) {
    if (e instanceof XccdfError || e instanceof StigZipError) throw createError({ statusCode: 422, statusMessage: e.message })
    throw e
  }
})

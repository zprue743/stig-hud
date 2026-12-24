import { getRouterParam, getValidatedQuery } from 'h3'
import { z } from 'zod'
import { getRule } from '../../../repos/catalog'
import { definePolicy } from '../../../utils/access'
import { NotFoundError } from '../../../utils/errors'
import { libraryVersion, withPack } from '../../../utils/library-rules'

const Query = z.object({ versionId: z.uuid().optional() })

/** One rule in full, with how the rule pack checks it (spec 12.2). */
export default definePolicy('library.read', async (event, ctx) => {
  const q = await getValidatedQuery(event, Query.parse)
  const groupId = getRouterParam(event, 'groupId') ?? ''
  if (!/^V-\d+$/.test(groupId)) throw new NotFoundError()
  const version = await libraryVersion(ctx.db, q.versionId)
  const rule = await getRule(ctx.db, version.id, groupId)
  if (!rule) throw new NotFoundError()
  const [row] = await withPack(version.slug, [rule])
  const { contentHash: _hash, ...text } = rule
  return { ...text, version: { id: version.id, slug: version.slug, version: version.version, release: version.release }, family: row!.family, methods: row!.methods, scannable: row!.scannable, notApplicableWhen: row!.notApplicableWhen, pathHints: row!.pathHints }
})

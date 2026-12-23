import { diffBenchmarks, type ParsedRule } from '@astra/core'
import { z } from 'zod'
import { getDb } from '../../db/client'
import { getRules, getVersion } from '../../repos/catalog'

const Query = z.object({ from: z.uuid(), to: z.uuid() })
const brief = (r: ParsedRule) => ({ groupId: r.groupId, title: r.title, severity: r.severity })

export default defineEventHandler(async (event) => {
  const q = await getValidatedQuery(event, Query.parse)
  const db = getDb()
  const [from, to] = await Promise.all([getVersion(db, q.from), getVersion(db, q.to)])
  if (!from || !to) throw createError({ statusCode: 404, statusMessage: 'That STIG release was not found.' })
  const d = diffBenchmarks(await getRules(db, q.from), await getRules(db, q.to))
  return {
    from: { id: from.id, version: from.version, release: from.release },
    to: { id: to.id, version: to.version, release: to.release },
    unchanged: d.unchanged.length,
    added: d.added.map(brief),
    removed: d.removed.map(brief),
    changed: d.changed.map((c) => ({
      ...brief(c.to),
      fields: c.fields,
      text: Object.fromEntries(c.fields.map((f) => [f, { from: c.from[f], to: c.to[f] }])),
    })),
  }
})

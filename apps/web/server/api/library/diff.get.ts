import { diffBenchmarks, type ParsedRule } from '@astra/core'
import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { getRules, getVersion } from '../../repos/catalog'
import { definePolicy } from '../../utils/access'
import { NotFoundError } from '../../utils/errors'

const Query = z.object({ from: z.uuid(), to: z.uuid() })
const brief = (r: ParsedRule) => ({ groupId: r.groupId, title: r.title, severity: r.severity })

export default definePolicy('library.read', async (event, { db }) => {
  const q = await getValidatedQuery(event, Query.parse)
  const [from, to] = await Promise.all([getVersion(db, q.from), getVersion(db, q.to)])
  if (!from || !to) throw new NotFoundError('That STIG release was not found.')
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

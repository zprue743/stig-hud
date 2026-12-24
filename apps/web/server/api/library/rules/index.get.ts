import { SEVERITIES } from '@astra/core'
import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { getRules } from '../../../repos/catalog'
import { definePolicy } from '../../../utils/access'
import { libraryVersion, withPack } from '../../../utils/library-rules'

const Query = z.object({
  versionId: z.uuid().optional(),
  /** Words from the title, check or fix text, or a rule ID (V-, SV- or APSC-DV-). */
  q: z.string().trim().max(200).optional(),
  severity: z.enum(SEVERITIES).optional(),
  cci: z.string().regex(/^CCI-\d{6}$/).optional(),
  family: z.string().max(100).optional(),
})

/** Finds rules in one release of the library. The rule text is public; the list carries titles, not the full text. */
export default definePolicy('library.read', async (event, ctx) => {
  const q = await getValidatedQuery(event, Query.parse)
  const version = await libraryVersion(ctx.db, q.versionId)
  const words = (q.q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const rows = (await withPack(version.slug, await getRules(ctx.db, version.id))).filter(({ rule, family }) => {
    if (q.severity && rule.severity !== q.severity) return false
    if (q.cci && !rule.ccis.includes(q.cci)) return false
    if (q.family && family !== q.family) return false
    if (words.length === 0) return true
    const text = `${rule.groupId} ${rule.ruleId} ${rule.stigId} ${rule.title} ${rule.checkText} ${rule.fixText} ${rule.legacyIds.join(' ')}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
  return {
    version: { id: version.id, slug: version.slug, version: version.version, release: version.release },
    rules: rows.map(({ rule, family }) => ({ groupId: rule.groupId, stigId: rule.stigId, severity: rule.severity, title: rule.title, family, ccis: rule.ccis })),
  }
})

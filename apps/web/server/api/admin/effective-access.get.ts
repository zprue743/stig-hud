import { createError, getValidatedQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { accessOfUser, accessToRepository } from '../../repos/grants'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { toCsv } from '../../utils/csv'

const Query = z.object({ user: z.uuid().optional(), repository: z.uuid().optional(), format: z.enum(['json', 'csv']).default('json') })

/** "Who can see what": by person or by repository, with the reason for each line. */
export default definePolicy('installation.manage', async (event, { db, user }) => {
  const q = await getValidatedQuery(event, Query.parse)
  if (!q.user === !q.repository) throw createError({ statusCode: 400, statusMessage: 'Give either a person or a repository.' })
  const result = q.user ? await accessOfUser(db, q.user) : await accessToRepository(db, q.repository!)
  if (q.format === 'json') return result
  await audit(db, user.id, 'access.exported', q.user ?? q.repository!, {})
  setResponseHeader(event, 'content-type', 'text/csv; charset=utf-8')
  setResponseHeader(event, 'content-disposition', 'attachment; filename="astra-access.csv"')
  if ('people' in result) return toCsv(['login', 'name', 'role', 'reason'], result.people.map((p) => [p.login, p.name, p.role, p.reasons.join('; ')]))
  return toCsv(['team', 'role', 'reason', 'repositories'], result.teams.map((t) => [t.teamName, t.role, t.reasons.join('; '), t.repositories.join('; ')]))
})

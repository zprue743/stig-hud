import { and, desc, eq, sql, type SQL } from 'drizzle-orm'
import { getValidatedQuery } from 'h3'
import { z } from 'zod'
import { auditLog, users } from '../../db/schema'
import { definePolicy } from '../../utils/access'

const Query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  team: z.uuid().optional(),
  actor: z.uuid().optional(),
  action: z.string().max(80).optional(),
})

export default definePolicy('installation.manage', async (event, { db }) => {
  const q = await getValidatedQuery(event, Query.parse)
  const where: SQL[] = []
  if (q.team) where.push(eq(auditLog.teamId, q.team))
  if (q.actor) where.push(eq(auditLog.actor, q.actor))
  if (q.action) where.push(eq(auditLog.action, q.action))
  const cond = where.length ? and(...where) : undefined
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(cond)
  const rows = await db
    .select({ id: auditLog.id, at: auditLog.at, actor: auditLog.actor, actorName: users.name, actorLogin: users.login, teamId: auditLog.teamId, action: auditLog.action, subject: auditLog.subject, detail: auditLog.detail })
    .from(auditLog)
    .leftJoin(users, sql`${users.id}::text = ${auditLog.actor}`)
    .where(cond)
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize)
  return { rows, total: count?.n ?? 0, page: q.page, pageSize: q.pageSize }
})

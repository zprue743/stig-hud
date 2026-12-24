import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { checklistItems, checklists, repositories, teams } from '../db/schema'
import { ConflictError, NotFoundError } from '../utils/errors'

export type TeamRow = typeof teams.$inferSelect
export interface TeamSettings { reviewIntervalDays?: number | null; poamDueDays?: { high: number; medium: number; low: number } }

export const teamSlug = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'team'

export async function createTeam(db: Db, name: string, opts: { managedByFile?: boolean } = {}): Promise<TeamRow> {
  const clean = name.trim()
  const [row] = await db.insert(teams).values({ name: clean, slug: teamSlug(clean), managedByFile: opts.managedByFile ?? false }).onConflictDoNothing().returning()
  if (!row) throw new ConflictError('A team with that name already exists.')
  return row
}

export async function listTeams(db: Db, opts: { includeArchived?: boolean } = {}) {
  const rows = await db
    .select({
      id: teams.id, name: teams.name, slug: teams.slug, archivedAt: teams.archivedAt, managedByFile: teams.managedByFile,
      monthlyTokenLimit: teams.monthlyTokenLimit, settings: teams.settings,
      // The team's id is written with its table name: in a query on one table Drizzle writes a bare "id",
      // which inside this subquery would mean the repository's own id and count nothing.
      repositoryCount: sql<number>`(select count(*)::int from ${repositories} where ${repositories}."team_id" = ${teams}."id")`,
    })
    .from(teams)
    .where(opts.includeArchived ? undefined : isNull(teams.archivedAt))
    .orderBy(teams.name)
  return rows
}

export async function getTeam(db: Db, id: string): Promise<TeamRow> {
  const [row] = await db.select().from(teams).where(eq(teams.id, id))
  if (!row) throw new NotFoundError('That team was not found.')
  return row
}

export async function updateTeam(db: Db, id: string, patch: { name?: string; archived?: boolean; monthlyTokenLimit?: number | null }): Promise<TeamRow> {
  const cur = await getTeam(db, id)
  if (cur.managedByFile && patch.name !== undefined && patch.name.trim() !== cur.name) {
    throw new ConflictError('This team is defined in the access file. Rename it there.')
  }
  const set: Partial<TeamRow> = {}
  if (patch.name !== undefined) { set.name = patch.name.trim(); set.slug = teamSlug(patch.name) }
  if (patch.archived !== undefined) set.archivedAt = patch.archived ? (cur.archivedAt ?? new Date()) : null
  if (patch.monthlyTokenLimit !== undefined) set.monthlyTokenLimit = patch.monthlyTokenLimit
  if (set.slug && set.slug !== cur.slug) {
    const clash = await db.select({ id: teams.id }).from(teams).where(eq(teams.slug, set.slug))
    if (clash.length) throw new ConflictError('A team with that name already exists.')
  }
  if (Object.keys(set).length === 0) return cur
  const [row] = await db.update(teams).set(set).where(eq(teams.id, id)).returning()
  return row!
}

export async function updateTeamSettings(db: Db, id: string, patch: TeamSettings & { useDefaultInterval?: boolean }): Promise<TeamSettings> {
  const cur = await getTeam(db, id)
  const next: TeamSettings = { ...(cur.settings as TeamSettings) }
  if (patch.useDefaultInterval) delete next.reviewIntervalDays
  else if (patch.reviewIntervalDays !== undefined) next.reviewIntervalDays = patch.reviewIntervalDays
  if (patch.poamDueDays) next.poamDueDays = patch.poamDueDays
  await db.update(teams).set({ settings: next }).where(eq(teams.id, id))
  return next
}

// Repositories

export interface RepositoryRow { id: string; teamId: string; teamName: string; fullPath: string; codeHostId: string | null; defaultBranch: string; createdAt: Date }
const repoColumns = {
  id: repositories.id, teamId: repositories.teamId, teamName: teams.name, fullPath: repositories.fullPath,
  codeHostId: repositories.codeHostId, defaultBranch: repositories.defaultBranch, createdAt: repositories.createdAt,
}

/** Repositories of the given teams only. Pass the caller's team IDs; an empty list returns nothing. */
export async function listRepositories(db: Db, teamIds: string[]): Promise<RepositoryRow[]> {
  if (teamIds.length === 0) return []
  return db.select(repoColumns).from(repositories).innerJoin(teams, eq(teams.id, repositories.teamId))
    .where(and(inArray(repositories.teamId, teamIds), isNull(teams.archivedAt))).orderBy(teams.name, repositories.fullPath)
}

/** For each repository that has an active checklist: how many rules it holds, how many are open and how many nobody has reviewed. */
export async function checklistProgress(db: Db, repositoryIds: string[]): Promise<Map<string, { total: number; open: number; notReviewed: number }>> {
  if (repositoryIds.length === 0) return new Map()
  const rows = await db
    .select({
      repositoryId: checklists.repositoryId,
      total: sql<number>`count(*)::int`,
      open: sql<number>`(count(*) filter (where ${checklistItems.status} = 'open'))::int`,
      notReviewed: sql<number>`(count(*) filter (where ${checklistItems.status} = 'not_reviewed'))::int`,
    })
    .from(checklistItems).innerJoin(checklists, eq(checklists.id, checklistItems.checklistId))
    .where(and(inArray(checklists.repositoryId, repositoryIds), eq(checklists.state, 'active')))
    .groupBy(checklists.repositoryId)
  return new Map(rows.map(({ repositoryId, ...counts }) => [repositoryId, counts]))
}

export async function getRepository(db: Db, id: string, teamIds: string[]): Promise<RepositoryRow> {
  const [row] = teamIds.length
    ? await db.select(repoColumns).from(repositories).innerJoin(teams, eq(teams.id, repositories.teamId)).where(and(eq(repositories.id, id), inArray(repositories.teamId, teamIds)))
    : []
  if (!row) throw new NotFoundError('That repository was not found.')
  return row
}

export async function createRepository(db: Db, input: { teamId: string; fullPath: string; codeHostId?: string | null; externalId?: string; defaultBranch?: string; installationId?: number | null }): Promise<string> {
  const fullPath = input.fullPath.trim().replace(/^\/+|\/+$/g, '')
  const where = and(eq(repositories.fullPath, fullPath), input.codeHostId ? eq(repositories.codeHostId, input.codeHostId) : isNull(repositories.codeHostId))
  const clash = await db.select({ id: repositories.id }).from(repositories).where(where)
  if (clash.length) throw new ConflictError('That repository is already connected. A repository belongs to one team; an admin can move it.')
  const [row] = await db.insert(repositories).values({
    teamId: input.teamId, fullPath, codeHostId: input.codeHostId ?? null, externalId: input.externalId ?? '',
    defaultBranch: input.defaultBranch ?? 'main', installationId: input.installationId ?? null,
  }).returning({ id: repositories.id })
  return row!.id
}

export async function moveRepository(db: Db, id: string, toTeamId: string): Promise<{ fromTeamId: string; fullPath: string }> {
  const [cur] = await db.select().from(repositories).where(eq(repositories.id, id))
  if (!cur) throw new NotFoundError('That repository was not found.')
  await getTeam(db, toTeamId)
  await db.update(repositories).set({ teamId: toTeamId }).where(eq(repositories.id, id))
  return { fromTeamId: cur.teamId, fullPath: cur.fullPath }
}

export async function deleteRepository(db: Db, id: string): Promise<void> {
  await db.delete(repositories).where(eq(repositories.id, id))
}

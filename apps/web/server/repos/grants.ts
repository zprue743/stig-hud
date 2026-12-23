import { and, eq, isNull, or, sql } from 'drizzle-orm'
import { ROLE_LABEL, ROLES, effectiveAccess, type Role } from '@astra/core'
import type { Db } from '../db/client'
import { accessGrants, groupMappings, invitations, repositories, teams, users } from '../db/schema'
import { ConflictError, NotFoundError } from '../utils/errors'

export const isRole = (v: string): v is Role => (ROLES as readonly string[]).includes(v)

async function activeAdminCount(db: Db): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(users).where(and(eq(users.isAdmin, true), eq(users.active, true)))
  return r?.n ?? 0
}

export async function listPeople(db: Db) {
  const people = await db.select({ id: users.id, login: users.login, name: users.name, email: users.email, isAdmin: users.isAdmin, active: users.active, lastSeenAt: users.lastSeenAt }).from(users).orderBy(users.login)
  const grants = await db
    .select({ id: accessGrants.id, userId: accessGrants.userId, teamId: accessGrants.teamId, teamName: teams.name, role: accessGrants.role, source: accessGrants.source })
    .from(accessGrants).leftJoin(teams, eq(teams.id, accessGrants.teamId))
  const pending = await db.select({ id: invitations.id, login: invitations.login, teamId: invitations.teamId, teamName: teams.name, role: invitations.role })
    .from(invitations).innerJoin(teams, eq(teams.id, invitations.teamId)).where(isNull(invitations.acceptedAt))
  return {
    people: people.map((p) => ({ ...p, grants: grants.filter((g) => g.userId === p.id).map(({ userId: _u, ...g }) => g) })),
    invitations: pending,
  }
}

/** Changes the admin flag or deactivates a person. The last active admin cannot lose either. */
export async function updatePerson(db: Db, id: string, patch: { isAdmin?: boolean; active?: boolean }) {
  return db.transaction(async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, id)).for('update')
    if (!u) throw new NotFoundError('That person was not found.')
    const losesAdmin = u.isAdmin && u.active && (patch.isAdmin === false || patch.active === false)
    if (losesAdmin && (await activeAdminCount(tx as unknown as Db)) <= 1) {
      throw new ConflictError('This is the only admin. Make someone else an admin first.')
    }
    const [row] = await tx.update(users).set(patch).where(eq(users.id, id)).returning({ id: users.id, login: users.login, isAdmin: users.isAdmin, active: users.active })
    return row!
  })
}

export async function addGrant(db: Db, input: { userId: string; teamId: string | null; role: Role; grantedBy: string }): Promise<string> {
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, input.userId))
  if (!u) throw new NotFoundError('That person was not found.')
  const same = await db.select({ id: accessGrants.id, role: accessGrants.role }).from(accessGrants).where(and(
    eq(accessGrants.userId, input.userId), eq(accessGrants.source, 'manual'),
    input.teamId ? eq(accessGrants.teamId, input.teamId) : isNull(accessGrants.teamId),
  ))
  if (same.length) {
    await db.update(accessGrants).set({ role: input.role, grantedBy: input.grantedBy }).where(eq(accessGrants.id, same[0]!.id))
    return same[0]!.id
  }
  const [row] = await db.insert(accessGrants).values({ ...input, source: 'manual' }).returning({ id: accessGrants.id })
  return row!.id
}

/** Removes a grant made by hand. `teamId` limits it to one team, for a team lead. */
export async function removeGrant(db: Db, grantId: string, teamId?: string): Promise<{ userId: string; teamId: string | null; role: string }> {
  const [g] = await db.select().from(accessGrants).where(eq(accessGrants.id, grantId))
  if (!g || (teamId !== undefined && g.teamId !== teamId)) throw new NotFoundError('That grant was not found.')
  if (g.source !== 'manual') throw new ConflictError('This access comes from an identity-provider group. Remove the person from the group, or change the group mapping.')
  await db.delete(accessGrants).where(eq(accessGrants.id, grantId))
  return { userId: g.userId, teamId: g.teamId, role: g.role }
}

/** Adds a person to a team by login: a grant when they have signed in before, otherwise an invitation. */
export async function addMember(db: Db, input: { teamId: string; login: string; role: Role; by: string }): Promise<{ kind: 'grant' | 'invitation'; id: string }> {
  const login = input.login.trim().replace(/^@/, '')
  const [u] = await db.select({ id: users.id }).from(users).where(sql`lower(${users.login}) = ${login.toLowerCase()}`)
  if (u) return { kind: 'grant', id: await addGrant(db, { userId: u.id, teamId: input.teamId, role: input.role, grantedBy: input.by }) }
  const open = await db.select({ id: invitations.id }).from(invitations).where(and(eq(invitations.teamId, input.teamId), sql`lower(${invitations.login}) = ${login.toLowerCase()}`, isNull(invitations.acceptedAt)))
  if (open.length) {
    await db.update(invitations).set({ role: input.role }).where(eq(invitations.id, open[0]!.id))
    return { kind: 'invitation', id: open[0]!.id }
  }
  const [row] = await db.insert(invitations).values({ login, teamId: input.teamId, role: input.role, invitedBy: input.by }).returning({ id: invitations.id })
  return { kind: 'invitation', id: row!.id }
}

export async function removeInvitation(db: Db, id: string, teamId?: string): Promise<void> {
  const [i] = await db.select().from(invitations).where(eq(invitations.id, id))
  if (!i || (teamId !== undefined && i.teamId !== teamId)) throw new NotFoundError('That invitation was not found.')
  await db.delete(invitations).where(eq(invitations.id, id))
}

export async function teamPage(db: Db, teamId: string) {
  const members = await db
    .select({ grantId: accessGrants.id, userId: users.id, login: users.login, name: users.name, role: accessGrants.role, source: accessGrants.source, allTeams: sql<boolean>`${accessGrants.teamId} is null`, active: users.active })
    .from(accessGrants).innerJoin(users, eq(users.id, accessGrants.userId))
    .where(or(eq(accessGrants.teamId, teamId), isNull(accessGrants.teamId))).orderBy(users.login)
  const pending = await db.select({ id: invitations.id, login: invitations.login, role: invitations.role, createdAt: invitations.createdAt }).from(invitations)
    .where(and(eq(invitations.teamId, teamId), isNull(invitations.acceptedAt))).orderBy(invitations.login)
  const mappings = await db.select({ id: groupMappings.id, groupPath: groupMappings.groupPath, role: groupMappings.role, managedByFile: groupMappings.managedByFile, allTeams: sql<boolean>`${groupMappings.teamId} is null` })
    .from(groupMappings).where(and(or(eq(groupMappings.teamId, teamId), isNull(groupMappings.teamId)), sql`${groupMappings.role} <> 'admin'`)).orderBy(groupMappings.groupPath)
  const repos = await db.select({ id: repositories.id, fullPath: repositories.fullPath, codeHostId: repositories.codeHostId }).from(repositories).where(eq(repositories.teamId, teamId)).orderBy(repositories.fullPath)
  return { members, invitations: pending, mappings, repositories: repos }
}

// Group mappings

export async function listMappings(db: Db) {
  return db.select({ id: groupMappings.id, groupPath: groupMappings.groupPath, teamId: groupMappings.teamId, teamName: teams.name, role: groupMappings.role, managedByFile: groupMappings.managedByFile })
    .from(groupMappings).leftJoin(teams, eq(teams.id, groupMappings.teamId)).orderBy(groupMappings.groupPath)
}

export async function addMapping(db: Db, input: { groupPath: string; teamId: string | null; role: Role | 'admin'; managedByFile?: boolean }): Promise<string> {
  const teamId = input.role === 'admin' ? null : input.teamId
  const same = await db.select({ id: groupMappings.id }).from(groupMappings).where(and(
    eq(groupMappings.groupPath, input.groupPath), eq(groupMappings.role, input.role), teamId ? eq(groupMappings.teamId, teamId) : isNull(groupMappings.teamId),
  ))
  if (same.length) throw new ConflictError('That mapping already exists.')
  const [row] = await db.insert(groupMappings).values({ groupPath: input.groupPath, teamId, role: input.role, managedByFile: input.managedByFile ?? false }).returning({ id: groupMappings.id })
  return row!.id
}

export async function removeMapping(db: Db, id: string): Promise<{ groupPath: string; role: string; teamId: string | null }> {
  const [m] = await db.select().from(groupMappings).where(eq(groupMappings.id, id))
  if (!m) throw new NotFoundError('That mapping was not found.')
  if (m.managedByFile) throw new ConflictError('This mapping is defined in the access file. Change it there.')
  await db.delete(groupMappings).where(eq(groupMappings.id, id))
  return { groupPath: m.groupPath, role: m.role, teamId: m.teamId }
}

// Who can see what

const where = (teamName: string | null) => (teamName ? `in ${teamName}` : 'in all teams')
const reason = (g: { role: string; source: string; teamName: string | null }) =>
  `${g.source === 'group' ? 'Through an identity group:' : 'Granted'} ${ROLE_LABEL[g.role as Role].toLowerCase()} ${where(g.teamName)}`

/** Every team and repository one person can reach, with the grant behind each. */
export async function accessOfUser(db: Db, userId: string) {
  const [u] = await db.select({ id: users.id, login: users.login, name: users.name, isAdmin: users.isAdmin, active: users.active }).from(users).where(eq(users.id, userId))
  if (!u) throw new NotFoundError('That person was not found.')
  const allTeams = await db.select({ id: teams.id, name: teams.name }).from(teams).where(isNull(teams.archivedAt)).orderBy(teams.name)
  const grants = await db.select({ teamId: accessGrants.teamId, teamName: teams.name, role: accessGrants.role, source: accessGrants.source })
    .from(accessGrants).leftJoin(teams, eq(teams.id, accessGrants.teamId)).where(eq(accessGrants.userId, userId))
  const repos = await db.select({ teamId: repositories.teamId, fullPath: repositories.fullPath }).from(repositories).orderBy(repositories.fullPath)
  const access = effectiveAccess({ isAdmin: false, grants: grants as { teamId: string | null; role: Role }[], teamIds: allTeams.map((t) => t.id) })
  const out = allTeams.filter((t) => u.isAdmin || access.teams[t.id]).map((t) => ({
    teamId: t.id,
    teamName: t.name,
    role: u.isAdmin ? ('lead' as Role) : access.teams[t.id]!,
    reasons: u.isAdmin ? ['Admin'] : grants.filter((g) => g.teamId === null || g.teamId === t.id).map(reason),
    repositories: repos.filter((r) => r.teamId === t.id).map((r) => r.fullPath),
  }))
  return { user: u, teams: u.active ? out : [] }
}

/** Everyone who can reach one repository, and why. */
export async function accessToRepository(db: Db, repositoryId: string) {
  const [repo] = await db.select({ id: repositories.id, fullPath: repositories.fullPath, teamId: repositories.teamId, teamName: teams.name })
    .from(repositories).innerJoin(teams, eq(teams.id, repositories.teamId)).where(eq(repositories.id, repositoryId))
  if (!repo) throw new NotFoundError('That repository was not found.')
  const grants = await db.select({ userId: accessGrants.userId, teamId: accessGrants.teamId, teamName: teams.name, role: accessGrants.role, source: accessGrants.source })
    .from(accessGrants).leftJoin(teams, eq(teams.id, accessGrants.teamId)).where(or(eq(accessGrants.teamId, repo.teamId), isNull(accessGrants.teamId)))
  const people = await db.select({ id: users.id, login: users.login, name: users.name, isAdmin: users.isAdmin }).from(users).where(eq(users.active, true)).orderBy(users.login)
  const out = people.flatMap((p) => {
    const mine = grants.filter((g) => g.userId === p.id)
    if (!p.isAdmin && mine.length === 0) return []
    const role = p.isAdmin ? 'admin' : effectiveAccess({ isAdmin: false, grants: mine as { teamId: string | null; role: Role }[], teamIds: [repo.teamId] }).teams[repo.teamId]!
    return [{ id: p.id, login: p.login, name: p.name, role, reasons: p.isAdmin ? ['Admin'] : mine.map(reason) }]
  })
  return { repository: repo, people: out }
}


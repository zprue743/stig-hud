import { and, eq, isNull, sql } from 'drizzle-orm'
import { effectiveAccess, grantsFromGroups, type Access, type GroupMapping, type Role } from '@astra/core'
import { getRequestHeader, type H3Event } from 'h3'
import type { Db } from '../db/client'
import { accessGrants, groupMappings, invitations, teams, users } from '../db/schema'
import { getSettings } from '../repos/settings'
import { tokenOwner, type TokenGrant } from '../repos/tokens'
import { audit } from './audit'
import { publish } from './bus'
import { oidcSignIn, type AuthMode } from './config'
import { SignInRefusedError } from './errors'
import { appSession } from './session'

export interface SessionUser { id: string; login: string; name: string; email: string; isAdmin: boolean }
export interface Auth { user: SessionUser; access: Access; csrf: string; /** Set when the request carried an API token, not a session. */ token?: TokenGrant }
export interface Identity { subject: string; login: string; name?: string; email?: string; groups?: string[] }

export class UnauthorizedError extends Error {
  constructor(message = 'Sign in to continue.') { super(message); this.name = 'UnauthorizedError' }
}

/** Reads a person's access from the database. Called on every request, so a removed grant takes effect at once. */
export async function loadAccess(db: Db, userId: string): Promise<{ user: SessionUser; access: Access } | null> {
  const [u] = await db.select().from(users).where(eq(users.id, userId))
  if (!u || !u.active) return null
  const allTeams = await db.select({ id: teams.id }).from(teams).where(isNull(teams.archivedAt))
  const teamIds = allTeams.map((t) => t.id)
  const user: SessionUser = { id: u.id, login: u.login, name: u.name, email: u.email, isAdmin: u.isAdmin }
  if (u.isAdmin) return { user, access: { userId: u.id, isAdmin: true, teams: Object.fromEntries(teamIds.map((id) => [id, 'lead' as Role])) } }
  const grants = await db.select({ teamId: accessGrants.teamId, role: accessGrants.role }).from(accessGrants).where(eq(accessGrants.userId, userId))
  return { user, access: effectiveAccess({ userId: u.id, isAdmin: false, grants: grants as { teamId: string | null; role: Role }[], teamIds }) }
}

/** The signed-in person for this request, or null. Ends a session that sat idle too long. */
export async function loadAuth(event: H3Event, db: Db, now = Date.now()): Promise<Auth | null> {
  if (event.context.auth !== undefined) return event.context.auth as Auth | null
  const bearer = /^Bearer\s+(\S+)$/i.exec(getRequestHeader(event, 'authorization') ?? '')?.[1]
  if (bearer) {
    // A token acts as its owner with their access as it is now (spec 5A.4), but never as an admin:
    // running the installation is done signed in. A token that does not work is not helped by a cookie.
    const owner = await tokenOwner(db, bearer, new Date(now))
    const loaded = owner ? await loadAccess(db, owner.userId) : null
    const tokenAuth: Auth | null = owner && loaded ? { user: { ...loaded.user, isAdmin: false }, access: { ...loaded.access, isAdmin: false }, csrf: '', token: owner.grant } : null
    event.context.auth = tokenAuth
    return tokenAuth
  }
  const session = await appSession(event)
  const { userId, csrf, seenAt } = session.data
  let auth: Auth | null = null
  if (userId && csrf) {
    const idleMs = (await getSettings(db)).sessionIdleMinutes * 60_000
    if (seenAt !== undefined && now - seenAt > idleMs) {
      await session.clear()
    } else {
      const loaded = await loadAccess(db, userId)
      if (!loaded) await session.clear()
      else {
        auth = { ...loaded, csrf }
        // Re-seal the cookie at most twice a minute; every request would be wasteful.
        if (seenAt === undefined || now - seenAt > 30_000) await session.update({ seenAt: now })
      }
    }
  }
  event.context.auth = auth
  return auth
}

async function adminExists(db: Db): Promise<boolean> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(users).where(and(eq(users.isAdmin, true), eq(users.active, true)))
  return (row?.n ?? 0) > 0
}

/** Admin-group and team mappings, including the admin group named in the environment. */
export async function allGroupMappings(db: Db): Promise<GroupMapping[]> {
  const rows = await db.select({ groupPath: groupMappings.groupPath, teamId: groupMappings.teamId, role: groupMappings.role }).from(groupMappings)
  const out = rows as GroupMapping[]
  const envAdmin = oidcSignIn()?.adminGroup
  if (envAdmin) out.push({ groupPath: envAdmin, teamId: null, role: 'admin' })
  return out
}

/** Takes away the admin flag and every role that came from identity-provider groups, and closes what is open with them. */
async function dropGroupAccess(db: Db, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(users).set({ isAdmin: false }).where(eq(users.id, userId))
    await tx.delete(accessGrants).where(and(eq(accessGrants.userId, userId), eq(accessGrants.source, 'group')))
    await publish(tx, { type: 'settings.changed', teamId: null, area: 'roles' })
  })
}

/**
 * Decides whether an identity that just proved itself may come in, and records it.
 * Returns the user ID, or throws SignInRefusedError with words the sign-in page can show.
 */
export async function signIn(db: Db, identity: Identity, mode: AuthMode): Promise<string> {
  const [existing] = await db.select().from(users).where(eq(users.subject, identity.subject))
  const refuse = async (reason: SignInRefusedError['reason'], message: string): Promise<never> => {
    await audit(db, existing?.id ?? 'system', 'sign_in.refused', identity.login, { reason, mode })
    throw new SignInRefusedError(reason, message)
  }
  if (existing && !existing.active) await refuse('deactivated', 'This account has been deactivated. Ask an ASTRA admin.')

  const profile = { login: identity.login, name: identity.name ?? existing?.name ?? '', email: identity.email ?? existing?.email ?? '', lastSeenAt: new Date() }
  let userId: string

  if (mode === 'oidc') {
    const g = grantsFromGroups(identity.groups ?? [], await allGroupMappings(db))
    const manual = existing
      ? await db.select({ id: accessGrants.id }).from(accessGrants).where(and(eq(accessGrants.userId, existing.id), eq(accessGrants.source, 'manual')))
      : []
    if (!g.isAdmin && g.grants.length === 0 && manual.length === 0) {
      // Sessions and tokens this person still holds must not keep what the groups gave.
      if (existing) await dropGroupAccess(db, existing.id)
      await refuse('no_mapped_group', 'You are signed in to the identity provider, but none of your groups has access to ASTRA. Ask an ASTRA admin.')
    }
    userId = await db.transaction(async (tx) => {
      const [u] = existing
        ? await tx.update(users).set({ ...profile, isAdmin: g.isAdmin }).where(eq(users.id, existing.id)).returning({ id: users.id })
        : await tx.insert(users).values({ subject: identity.subject, ...profile, isAdmin: g.isAdmin }).returning({ id: users.id })
      // Group grants are recomputed at every sign-in. Grants an admin made by hand are left alone.
      await tx.delete(accessGrants).where(and(eq(accessGrants.userId, u!.id), eq(accessGrants.source, 'group')))
      if (g.grants.length) await tx.insert(accessGrants).values(g.grants.map((x) => ({ userId: u!.id, teamId: x.teamId, role: x.role, source: 'group' })))
      return u!.id
    })
  } else {
    const first = !(await adminExists(db))
    const invites = await db.select().from(invitations).where(and(sql`lower(${invitations.login}) = ${identity.login.toLowerCase()}`, isNull(invitations.acceptedAt)))
    const grants = existing ? await db.select({ id: accessGrants.id }).from(accessGrants).where(eq(accessGrants.userId, existing.id)) : []
    if (!first && !existing?.isAdmin && grants.length === 0 && invites.length === 0) {
      await refuse('no_grant', 'You do not have access to ASTRA yet. Ask a team lead or an ASTRA admin to invite you.')
    }
    userId = await db.transaction(async (tx) => {
      const [u] = existing
        ? await tx.update(users).set(profile).where(eq(users.id, existing.id)).returning({ id: users.id })
        : await tx.insert(users).values({ subject: identity.subject, ...profile, isAdmin: first }).returning({ id: users.id })
      for (const inv of invites) {
        await tx.insert(accessGrants).values({ userId: u!.id, teamId: inv.teamId, role: inv.role, source: 'manual', grantedBy: inv.invitedBy })
        await tx.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, inv.id))
      }
      return u!.id
    })
    if (first && !existing?.isAdmin) await audit(db, userId, 'admin.first', identity.login, { note: 'The first person to sign in became the admin.' })
  }
  await audit(db, userId, 'sign_in', identity.login, { mode })
  return userId
}

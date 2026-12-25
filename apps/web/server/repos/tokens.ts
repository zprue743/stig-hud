import { createHash, randomBytes } from 'node:crypto'
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm'
import type { Db } from '../db/client'
import { apiTokens } from '../db/schema'
import { ConflictError, NotFoundError } from '../utils/errors'

export const TOKEN_PREFIX = 'astra_'
export const MAX_TOKENS = 10
const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const live = (userId: string, now: Date) => and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, now))

export interface TokenView { id: string; name: string; hint: string; canStartScans: boolean; createdAt: Date; expiresAt: Date; lastUsedAt: Date | null }
/** What a request that carries a token may do, besides being its owner. */
export interface TokenGrant { id: string; name: string; canStartScans: boolean }

/** A person's tokens that still work. The token itself is never stored, so it is never listed. */
export async function listTokens(db: Db, userId: string, now = new Date()): Promise<TokenView[]> {
  return db.select({ id: apiTokens.id, name: apiTokens.name, hint: apiTokens.hint, canStartScans: apiTokens.canStartScans, createdAt: apiTokens.createdAt, expiresAt: apiTokens.expiresAt, lastUsedAt: apiTokens.lastUsedAt })
    .from(apiTokens).where(live(userId, now)).orderBy(desc(apiTokens.createdAt))
}

/** Makes a token and returns it once. Only its hash is kept. */
export async function createToken(db: Db, userId: string, input: { name: string; expiresInDays: number; canStartScans?: boolean }, now = new Date()): Promise<{ id: string; token: string; expiresAt: Date }> {
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(apiTokens).where(live(userId, now))
  if ((count?.n ?? 0) >= MAX_TOKENS) throw new ConflictError(`You already have ${MAX_TOKENS} tokens. Revoke one you no longer use first.`)
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
  const expiresAt = new Date(now.getTime() + input.expiresInDays * 86_400_000)
  const [row] = await db.insert(apiTokens).values({ userId, name: input.name, tokenHash: hash(token), hint: token.slice(-4), canStartScans: input.canStartScans ?? false, expiresAt }).returning({ id: apiTokens.id })
  return { id: row!.id, token, expiresAt }
}

/** Revokes one of the person's own tokens. Someone else's token answers as if it were not there. */
export async function revokeToken(db: Db, userId: string, id: string, now = new Date()): Promise<void> {
  const done = await db.update(apiTokens).set({ revokedAt: now, updatedAt: now }).where(and(eq(apiTokens.id, id), live(userId, now))).returning({ id: apiTokens.id })
  if (done.length === 0) throw new NotFoundError()
}

/** The owner of a token that still works, or null. Notes the use at most once a minute. */
export async function tokenOwner(db: Db, token: string, now = new Date()): Promise<{ userId: string; grant: TokenGrant } | null> {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 200) return null
  const [row] = await db.select({ id: apiTokens.id, userId: apiTokens.userId, name: apiTokens.name, canStartScans: apiTokens.canStartScans, lastUsedAt: apiTokens.lastUsedAt }).from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, hash(token)), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, now)))
  if (!row) return null
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > 60_000) await db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id))
  return { userId: row.userId, grant: { id: row.id, name: row.name, canStartScans: row.canStartScans } }
}

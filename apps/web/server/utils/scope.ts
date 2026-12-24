import { eq } from 'drizzle-orm'
import type { Action } from '@astra/core'
import { createError, getRouterParam, readMultipartFormData, type H3Event } from 'h3'
import { z } from 'zod'
import { checklistItems, checklists, evidence, fixes, proposals, repositories, scans } from '../db/schema'
import type { Actor } from '../repos/checklists'
import type { PolicyContext } from './access'
import { NotFoundError } from './errors'

const Id = z.uuid()
/** A route parameter that must be an ID. Anything else is simply not found. */
export function idParam(event: H3Event, name = 'id'): string {
  const r = Id.safeParse(getRouterParam(event, name))
  if (!r.success) throw new NotFoundError()
  return r.data
}

/** The team that owns a repository, after checking the caller may take the route's action there. 404 for a team they cannot see. */
export async function repositoryScope(ctx: PolicyContext, repositoryId: string, action?: Action): Promise<string> {
  const [r] = await ctx.db.select({ teamId: repositories.teamId }).from(repositories).where(eq(repositories.id, repositoryId))
  if (!r) throw new NotFoundError()
  ctx.requireTeam(r.teamId, action)
  return r.teamId
}

export async function checklistScope(ctx: PolicyContext, checklistId: string, action?: Action): Promise<{ teamId: string; repositoryId: string }> {
  const [c] = await ctx.db
    .select({ teamId: repositories.teamId, repositoryId: checklists.repositoryId })
    .from(checklists)
    .innerJoin(repositories, eq(repositories.id, checklists.repositoryId))
    .where(eq(checklists.id, checklistId))
  if (!c) throw new NotFoundError()
  ctx.requireTeam(c.teamId, action)
  return c
}

export async function itemScope(ctx: PolicyContext, itemId: string, action?: Action): Promise<{ teamId: string; checklistId: string }> {
  const [i] = await ctx.db
    .select({ teamId: repositories.teamId, checklistId: checklistItems.checklistId })
    .from(checklistItems)
    .innerJoin(checklists, eq(checklists.id, checklistItems.checklistId))
    .innerJoin(repositories, eq(repositories.id, checklists.repositoryId))
    .where(eq(checklistItems.id, itemId))
  if (!i) throw new NotFoundError()
  ctx.requireTeam(i.teamId, action)
  return i
}

export async function evidenceScope(ctx: PolicyContext, evidenceId: string, action?: Action): Promise<{ teamId: string; itemId: string }> {
  const [e] = await ctx.db.select({ itemId: evidence.checklistItemId }).from(evidence).where(eq(evidence.id, evidenceId))
  if (!e?.itemId) throw new NotFoundError()
  const { teamId } = await itemScope(ctx, e.itemId, action)
  return { teamId, itemId: e.itemId }
}

export async function scanScope(ctx: PolicyContext, scanId: string, action?: Action): Promise<{ teamId: string; repositoryId: string; checklistId: string }> {
  const [s] = await ctx.db.select({ teamId: repositories.teamId, repositoryId: scans.repositoryId, checklistId: scans.checklistId }).from(scans).innerJoin(repositories, eq(repositories.id, scans.repositoryId)).where(eq(scans.id, scanId))
  if (!s) throw new NotFoundError()
  ctx.requireTeam(s.teamId, action)
  return s
}

export async function fixScope(ctx: PolicyContext, fixId: string, action?: Action): Promise<{ teamId: string; repositoryId: string }> {
  const [f] = await ctx.db.select({ teamId: repositories.teamId, repositoryId: fixes.repositoryId }).from(fixes).innerJoin(repositories, eq(repositories.id, fixes.repositoryId)).where(eq(fixes.id, fixId))
  if (!f) throw new NotFoundError()
  ctx.requireTeam(f.teamId, action)
  return f
}

export async function proposalScope(ctx: PolicyContext, proposalId: string, action?: Action): Promise<{ teamId: string; itemId: string }> {
  const [p] = await ctx.db.select({ itemId: proposals.checklistItemId }).from(proposals).where(eq(proposals.id, proposalId))
  if (!p) throw new NotFoundError()
  const { teamId } = await itemScope(ctx, p.itemId, action)
  return { teamId, itemId: p.itemId }
}

/** The caller as the checklist rules see them, for one team. */
export const actorIn = (ctx: PolicyContext, teamId: string): Actor => ({ userId: ctx.user.id, role: ctx.access.teams[teamId] ?? null, isAdmin: ctx.access.isAdmin })

export interface Upload { fileName: string; data: Buffer; fields: Record<string, string> }
/** Reads a multipart form with one `file` part. 400 without a file, 413 over the limit. */
export async function readUpload(event: H3Event, maxBytes: number, limitLabel: string): Promise<Upload> {
  const parts = (await readMultipartFormData(event)) ?? []
  const file = parts.find((p) => p.name === 'file' && p.filename)
  if (!file) throw createError({ statusCode: 400, statusMessage: 'Choose a file to upload.' })
  if (file.data.byteLength > maxBytes) throw createError({ statusCode: 413, statusMessage: `The file is larger than ${limitLabel}.` })
  const fields: Record<string, string> = {}
  for (const p of parts) if (p.name && !p.filename) fields[p.name] = p.data.toString('utf8')
  return { fileName: file.filename!.replace(/[\r\n"\\/]/g, '_').slice(0, 200), data: file.data, fields }
}

export const MAX_CHECKLIST_FILE_BYTES = 25 * 1024 * 1024
export const MAX_EVIDENCE_FILE_BYTES = 10 * 1024 * 1024

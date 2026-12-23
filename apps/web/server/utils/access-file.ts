import { readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import { LineCounter, parseDocument } from 'yaml'
import { z } from 'zod'
import type { Db } from '../db/client'
import { groupMappings, teams } from '../db/schema'
import { teamSlug } from '../repos/teams'

export class AccessFileError extends Error {
  constructor(message: string) { super(message); this.name = 'AccessFileError' }
}

const Role = z.enum(['report_reader', 'viewer', 'reviewer', 'lead'])
const Entry = z.strictObject({ group: z.string().min(1), role: Role })
const AccessFile = z.strictObject({
  admins: z.strictObject({ groups: z.array(z.string().min(1)).default([]) }).optional(),
  teams: z.array(z.strictObject({ name: z.string().trim().min(1).max(80), groups: z.array(Entry).default([]) })).default([]),
  allTeams: z.array(Entry).default([]),
})
export type AccessFile = z.infer<typeof AccessFile>

/** Reads and checks the file. Errors name the line, because this stops start-up. */
export function readAccessFile(file: string): AccessFile {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    throw new AccessFileError(`The access file ${file} could not be read: ${(e as Error).message}`)
  }
  const lines = new LineCounter()
  const doc = parseDocument(text, { lineCounter: lines })
  if (doc.errors.length) {
    const err = doc.errors[0]!
    throw new AccessFileError(`The access file ${file} is not valid YAML at line ${err.linePos?.[0].line ?? '?'}: ${err.message.split('\n')[0]}`)
  }
  const parsed = AccessFile.safeParse(doc.toJS() ?? {})
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    // Walk up the path until a node with a position is found.
    let line: number | undefined
    for (let p = [...issue.path]; line === undefined; p = p.slice(0, -1)) {
      const node = p.length ? doc.getIn(p, true) : doc.contents
      const range = (node as { range?: [number, number, number] } | undefined)?.range
      if (range) line = lines.linePos(range[0]).line
      if (p.length === 0) break
    }
    throw new AccessFileError(`The access file ${file} has a problem at line ${line ?? '?'} (${issue.path.join('.') || 'top level'}): ${issue.message}`)
  }
  return parsed.data
}

export interface AccessFileResult { teamsCreated: number; mappingsAdded: number; mappingsRemoved: number; hasAdminGroup: boolean }

/**
 * Makes the database match the file for everything the file manages (spec 5A.6): creates its
 * teams, adds its mappings and removes file-managed mappings it no longer lists. Rows made in
 * the admin area are never touched. Safe to run at every start.
 */
export async function applyAccessFile(db: Db, file: string): Promise<AccessFileResult> {
  const cfg = readAccessFile(file)
  return db.transaction(async (tx) => {
    const result: AccessFileResult = { teamsCreated: 0, mappingsAdded: 0, mappingsRemoved: 0, hasAdminGroup: (cfg.admins?.groups.length ?? 0) > 0 }
    const want: { groupPath: string; teamId: string | null; role: string }[] = []
    for (const g of cfg.admins?.groups ?? []) want.push({ groupPath: g, teamId: null, role: 'admin' })
    for (const e of cfg.allTeams) want.push({ groupPath: e.group, teamId: null, role: e.role })
    for (const t of cfg.teams) {
      const slug = teamSlug(t.name)
      let [team] = await tx.select().from(teams).where(eq(teams.slug, slug))
      if (!team) {
        [team] = await tx.insert(teams).values({ name: t.name, slug, managedByFile: true }).returning()
        result.teamsCreated++
      } else if (!team.managedByFile || team.name !== t.name) {
        await tx.update(teams).set({ managedByFile: true, name: t.name }).where(eq(teams.id, team.id))
      }
      for (const e of t.groups) want.push({ groupPath: e.group, teamId: team!.id, role: e.role })
    }
    const key = (m: { groupPath: string; teamId: string | null; role: string }) => `${m.groupPath}\n${m.teamId ?? ''}\n${m.role}`
    const wanted = new Map(want.map((m) => [key(m), m]))
    const existing = await tx.select().from(groupMappings)
    const have = new Set<string>()
    for (const m of existing) {
      const k = key(m)
      if (wanted.has(k)) {
        have.add(k)
        if (!m.managedByFile) await tx.update(groupMappings).set({ managedByFile: true }).where(eq(groupMappings.id, m.id))
      } else if (m.managedByFile) {
        await tx.delete(groupMappings).where(eq(groupMappings.id, m.id))
        result.mappingsRemoved++
      }
    }
    for (const [k, m] of wanted) {
      if (have.has(k)) continue
      await tx.insert(groupMappings).values({ ...m, managedByFile: true })
      result.mappingsAdded++
    }
    return result
  })
}

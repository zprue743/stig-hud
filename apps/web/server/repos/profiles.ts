import { FACTS, type Fact, type FactValue } from '@astra/ai'
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { systemProfiles } from '../db/schema'

export interface FactState { value: FactValue; locked: boolean }
export interface SystemProfile {
  facts: Record<Fact, FactState>
  notes: string
  /** Null when the description was written by a scan and no person has edited it. */
  editedBy: string | null
  updatedAt: Date | null
}

const VALUES: readonly string[] = ['yes', 'no', 'unknown']
function fill(stored: unknown): Record<Fact, FactState> {
  const raw = (stored ?? {}) as Partial<Record<string, Partial<FactState>>>
  return Object.fromEntries(FACTS.map((f) => {
    const s = raw[f]
    return [f, { value: s && VALUES.includes(String(s.value)) ? (s.value as FactValue) : 'unknown', locked: s?.locked === true }]
  })) as Record<Fact, FactState>
}

/** The system profile of a repository: what the system is and the facts applicability depends on. Every fact is present. */
export async function getProfile(db: Db, repositoryId: string): Promise<SystemProfile> {
  const [row] = await db.select().from(systemProfiles).where(eq(systemProfiles.repositoryId, repositoryId))
  return { facts: fill(row?.facts), notes: row?.notes ?? '', editedBy: row?.editedBy ?? null, updatedAt: row?.updatedAt ?? null }
}

async function write(db: Db, repositoryId: string, facts: Record<Fact, FactState>, notes: string, editedBy: string | null): Promise<void> {
  await db.insert(systemProfiles).values({ repositoryId, facts, notes, editedBy })
    .onConflictDoUpdate({ target: systemProfiles.repositoryId, set: { facts, notes, editedBy, updatedAt: new Date() } })
}

/** Saves a person's edit. Facts left out become unknown and unlocked. */
export async function saveProfile(db: Db, repositoryId: string, input: { facts: Partial<Record<Fact, Partial<FactState>>>; notes: string }, userId: string): Promise<SystemProfile> {
  await write(db, repositoryId, fill(input.facts), input.notes.trim(), userId)
  return getProfile(db, repositoryId)
}

/**
 * Saves what a scan learned. A locked fact is never changed, and a description a person wrote is
 * kept; a scan only fills in an empty description or replaces one an earlier scan wrote.
 */
export async function applyScanProfile(db: Db, repositoryId: string, learned: Record<Fact, FactValue>, notes: string): Promise<void> {
  const current = await getProfile(db, repositoryId)
  const facts = { ...current.facts }
  for (const f of FACTS) if (!facts[f].locked && learned[f]) facts[f] = { value: learned[f], locked: false }
  const scanMayWrite = notes.trim() !== '' && (current.notes === '' || (current.editedBy === null && current.updatedAt !== null))
  await write(db, repositoryId, facts, scanMayWrite ? notes.trim() : current.notes, scanMayWrite ? null : current.editedBy)
}

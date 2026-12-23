import { eq } from 'drizzle-orm'
import { resolveMarking, type Marking, type MarkingInput } from '@astra/core'
import type { Db } from '../db/client'
import { settings } from '../db/schema'

export type SettingsRow = typeof settings.$inferSelect

/** The single settings row, created with defaults on first read. */
export async function getSettings(db: Db): Promise<SettingsRow> {
  await db.insert(settings).values({ singleton: true }).onConflictDoNothing()
  const [row] = await db.select().from(settings).where(eq(settings.singleton, true))
  return row!
}

export async function updateSettings(db: Db, patch: Partial<Omit<SettingsRow, 'id' | 'createdAt' | 'updatedAt' | 'singleton'>>): Promise<SettingsRow> {
  await getSettings(db)
  const [row] = await db.update(settings).set(patch).where(eq(settings.singleton, true)).returning()
  return row!
}

/**
 * The banner to draw. ASTRA_BANNER_TEXT (with optional ASTRA_BANNER_COLOR) fixes it from the
 * environment, in which case the stored setting is ignored and the form is read-only.
 */
export function effectiveMarking(stored: MarkingInput, env: NodeJS.ProcessEnv = process.env): { marking: Marking; locked: boolean } {
  const text = env.ASTRA_BANNER_TEXT?.trim()
  if (text) {
    return { marking: resolveMarking({ text, background: env.ASTRA_BANNER_COLOR?.trim() || undefined, position: stored.position === 'top-bottom' ? 'top-bottom' : 'top' }), locked: true }
  }
  try {
    return { marking: resolveMarking(stored), locked: false }
  } catch {
    return { marking: resolveMarking({}), locked: false }
  }
}

import type { MarkingInput } from '@astra/core'
import { getDb } from '../db/client'
import { effectiveMarking, getSettings } from '../repos/settings'

/** What every page needs before it draws: the marking banner. Later tasks add the signed-in person and their access. */
export default defineEventHandler(async () => {
  const s = await getSettings(getDb())
  const { marking, locked } = effectiveMarking(s.marking as MarkingInput)
  return { marking, markingLocked: locked }
})

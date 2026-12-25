import type { MarkingInput } from '@astra/core'
import { inArray } from 'drizzle-orm'
import { teams } from '../db/schema'
import { effectiveMarking, getSettings } from '../repos/settings'
import { definePublic } from '../utils/access'
import { loadAuth } from '../utils/auth'
import { livePosition } from '../utils/bus'
import { authMode, githubSignIn, oidcSignIn } from '../utils/config'

/** What every page needs before it draws: the marking banner, who is signed in and what they can reach. */
export default definePublic(async (event, db) => {
  // Read before anything else, so a change made while the page is being drawn counts as not seen yet.
  const live = livePosition()
  const s = await getSettings(db)
  const { marking, locked } = effectiveMarking(s.marking as MarkingInput)
  const mode = authMode()
  const signInReady = mode === 'github' ? githubSignIn() !== null : mode === 'oidc' ? oidcSignIn() !== null : true
  const auth = await loadAuth(event, db)
  if (!auth) return { marking, markingLocked: locked, authMode: mode, signInReady, user: null, csrf: null, teams: [], live: null }
  const ids = Object.keys(auth.access.teams)
  const rows = ids.length ? await db.select({ id: teams.id, name: teams.name }).from(teams).where(inArray(teams.id, ids)).orderBy(teams.name) : []
  return {
    marking, markingLocked: locked, authMode: mode, signInReady,
    user: auth.user,
    csrf: auth.csrf,
    teams: rows.map((t) => ({ id: t.id, name: t.name, role: auth.access.teams[t.id]! })),
    live,
  }
})

import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { recalculateDueDates } from '../../../repos/checklists'
import { getSettings } from '../../../repos/settings'
import { updateTeamSettings } from '../../../repos/teams'
import { definePolicy } from '../../../utils/access'
import { idParam } from '../../../utils/scope'
import { audit } from '../../../utils/audit'
import { publish } from '../../../utils/bus'

const Days = z.object({ high: z.number().int().min(1).max(3650), medium: z.number().int().min(1).max(3650), low: z.number().int().min(1).max(3650) })
const Body = z.object({
  /** A number of days, `null` for off, or leave out with `useDefaultInterval` to follow the installation's setting. */
  reviewIntervalDays: z.number().int().min(1).max(730).nullable().optional(),
  useDefaultInterval: z.boolean().optional(),
  poamDueDays: Days.optional(),
})

export default definePolicy('team.manage', async (event, { db, user, requireTeam }) => {
  const teamId = idParam(event)
  requireTeam(teamId)
  const body = await readValidatedBody(event, Body.parse)
  const settings = await updateTeamSettings(db, teamId, body)
  if (body.useDefaultInterval || body.reviewIntervalDays !== undefined) {
    const days = 'reviewIntervalDays' in settings ? (settings.reviewIntervalDays ?? null) : (await getSettings(db)).reviewIntervalDays
    await recalculateDueDates(db, days, teamId)
  }
  await audit(db, user.id, 'team.settings_updated', teamId, { changed: Object.keys(body) }, teamId)
  await publish(db, { type: 'settings.changed', teamId, area: 'review' })
  return settings
})

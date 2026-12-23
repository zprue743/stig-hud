import { MARKING_PRESETS, resolveMarking, type MarkingInput } from '@astra/core'
import { createError, readValidatedBody } from 'h3'
import { z } from 'zod'
import { recalculateDueDates } from '../../repos/checklists'
import { effectiveMarking, getSettings, updateSettings } from '../../repos/settings'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'

const presets = Object.keys(MARKING_PRESETS) as [keyof typeof MARKING_PRESETS, ...(keyof typeof MARKING_PRESETS)[]]
const Marking = z.object({
  preset: z.enum(presets).optional(),
  text: z.string().max(80).optional(),
  caveat: z.string().max(40).optional(),
  background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  position: z.enum(['top', 'top-bottom', 'off']).optional(),
})
const Body = z.object({
  marking: Marking.optional(),
  sessionIdleMinutes: z.number().int().min(1).max(720).optional(),
  reviewIntervalDays: z.number().int().min(1).max(730).nullable().optional(),
  defaultTokenBudget: z.number().int().min(10_000).max(100_000_000).optional(),
  workerCount: z.number().int().min(1).max(16).optional(),
  exclusionGlobs: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  poamDueDays: z.object({ high: z.number().int().min(1).max(3650), medium: z.number().int().min(1).max(3650), low: z.number().int().min(1).max(3650) }).optional(),
})

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const before = await getSettings(db)
  if (body.marking) {
    if (effectiveMarking(before.marking as MarkingInput).locked) {
      throw createError({ statusCode: 409, statusMessage: 'The marking banner is set by ASTRA_BANNER_TEXT and cannot be changed here.' })
    }
    try {
      resolveMarking(body.marking as MarkingInput)
    } catch (e) {
      throw createError({ statusCode: 400, statusMessage: (e as Error).message })
    }
  }
  const row = await updateSettings(db, body)
  if (body.reviewIntervalDays !== undefined && body.reviewIntervalDays !== before.reviewIntervalDays) await recalculateDueDates(db, body.reviewIntervalDays)
  await audit(db, user.id, 'settings.updated', 'installation', { changed: Object.keys(body) })
  if (body.marking) await publish(db, { type: 'settings.changed', teamId: null, area: 'banner' })
  if (body.reviewIntervalDays !== undefined || body.poamDueDays) await publish(db, { type: 'settings.changed', teamId: null, area: 'review' })
  return {
    marking: row.marking as MarkingInput,
    sessionIdleMinutes: row.sessionIdleMinutes,
    reviewIntervalDays: row.reviewIntervalDays,
    poamDueDays: row.poamDueDays as { high: number; medium: number; low: number },
    defaultTokenBudget: row.defaultTokenBudget,
    workerCount: row.workerCount,
    exclusionGlobs: row.exclusionGlobs,
  }
})

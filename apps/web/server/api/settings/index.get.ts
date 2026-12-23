import type { MarkingInput } from '@astra/core'
import { effectiveMarking, getSettings } from '../../repos/settings'
import { definePolicy } from '../../utils/access'
import { authMode } from '../../utils/config'
import { enabledSources } from '../../utils/stig-sources'

export default definePolicy('installation.manage', async (_event, { db }) => {
  const s = await getSettings(db)
  const { marking, locked } = effectiveMarking(s.marking as MarkingInput)
  return {
    marking: s.marking as MarkingInput,
    effectiveMarking: marking,
    markingLocked: locked,
    sessionIdleMinutes: s.sessionIdleMinutes,
    reviewIntervalDays: s.reviewIntervalDays,
    poamDueDays: s.poamDueDays as { high: number; medium: number; low: number },
    defaultTokenBudget: s.defaultTokenBudget,
    workerCount: s.workerCount,
    exclusionGlobs: s.exclusionGlobs,
    authMode: authMode(),
    stigSources: enabledSources(),
  }
})

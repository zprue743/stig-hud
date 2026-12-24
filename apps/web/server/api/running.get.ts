import { runningFixes } from '../repos/fixes'
import { runningScans } from '../repos/scans'
import { definePolicy } from '../utils/access'

/** Everything ASTRA is working on now in the caller's teams, for the live indicators. Empty for someone who may only read reports. */
export default definePolicy('signed_in', async (_event, ctx) => {
  const teams = ctx.teamIds('team.read')
  const [scans, fixes] = await Promise.all([runningScans(ctx.db, teams), runningFixes(ctx.db, teams)])
  return { scans, fixes }
})

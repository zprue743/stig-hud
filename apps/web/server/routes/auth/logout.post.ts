import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { endSession } from '../../utils/session'

export default definePolicy('signed_in', async (event, { db, user }) => {
  await endSession(event)
  await audit(db, user.id, 'sign_out', user.login)
  return { ok: true }
})

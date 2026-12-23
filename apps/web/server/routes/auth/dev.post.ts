import { createError, readValidatedBody } from 'h3'
import { z } from 'zod'
import { definePublic } from '../../utils/access'
import { signIn } from '../../utils/auth'
import { authMode } from '../../utils/config'
import { startSession } from '../../utils/session'

const Body = z.object({ login: z.string().trim().min(1).max(80).regex(/^[\w.@-]+$/), groups: z.array(z.string().max(200)).max(50).optional() })

/**
 * Development sign-in: anyone who can reach the page signs in by typing a name. It exists so the
 * app can be tried without registering an OAuth application. Only when ASTRA_AUTH_MODE=dev.
 */
export default definePublic(async (event, db) => {
  if (authMode() !== 'dev') throw createError({ statusCode: 404 })
  const body = await readValidatedBody(event, Body.parse)
  const userId = await signIn(db, { subject: `dev:${body.login.toLowerCase()}`, login: body.login, name: body.login, groups: body.groups }, 'dev')
  await startSession(event, userId)
  return { ok: true }
})

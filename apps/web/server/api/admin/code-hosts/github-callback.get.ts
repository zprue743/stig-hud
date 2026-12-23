import { open } from '@astra/ai'
import { createError, getValidatedQuery, sendRedirect } from 'h3'
import { z } from 'zod'
import { hostDeps } from '../../../codehost'
import { convertManifest } from '../../../codehost/github'
import { addAppHost } from '../../../repos/codehosts'
import { definePolicy } from '../../../utils/access'
import { audit } from '../../../utils/audit'
import { appSecret } from '../../../utils/config'

const Query = z.object({ code: z.string().min(1).max(200), state: z.string().min(1).max(4000) })
const State = z.object({ baseUrl: z.string(), name: z.string(), userId: z.string(), expires: z.number() })

/** The host sends the admin back here once the App exists: its credentials are fetched and sealed, then the admin installs it. */
export default definePolicy('installation.manage', async (event, { db, user }) => {
  const q = await getValidatedQuery(event, Query.parse)
  let state: z.infer<typeof State>
  try {
    state = State.parse(JSON.parse(open(q.state, appSecret())))
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'This link did not come from ASTRA. Start again from the code hosts page.' })
  }
  if (state.userId !== user.id || state.expires < Date.now()) throw createError({ statusCode: 400, statusMessage: 'This link has expired. Start again from the code hosts page.' })
  const { installUrl, ...credentials } = await convertManifest(state.baseUrl, q.code, hostDeps().fetchImpl)
  const host = await addAppHost(db, { name: state.name, baseUrl: state.baseUrl, credentials })
  await audit(db, user.id, 'code_host.added', host.id, { kind: 'github', name: host.name, baseUrl: host.baseUrl, authKind: 'app' })
  return sendRedirect(event, installUrl)
})

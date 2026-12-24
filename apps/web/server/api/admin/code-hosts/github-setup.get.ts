import { seal } from '@astra/ai'
import { getValidatedQuery, setResponseHeader } from 'h3'
import { z } from 'zod'
import { githubManifestPage } from '../../../codehost/github'
import { cleanBaseUrl } from '../../../repos/codehosts'
import { definePolicy } from '../../../utils/access'
import { appSecret, baseUrl } from '../../../utils/config'

const Query = z.object({ baseUrl: z.url().max(500), name: z.string().trim().min(1).max(34), fixes: z.enum(['0', '1']).optional() })

/** Starts the App manifest flow against the host the admin named, hosted or Enterprise Server. */
export default definePolicy('installation.manage', async (event, { user }) => {
  const q = await getValidatedQuery(event, Query.parse)
  const host = cleanBaseUrl(q.baseUrl, 'github')
  const state = seal(JSON.stringify({ baseUrl: host, name: q.name, userId: user.id, expires: Date.now() + 3_600_000 }), appSecret())
  setResponseHeader(event, 'content-type', 'text/html; charset=utf-8')
  setResponseHeader(event, 'cache-control', 'no-store')
  return githubManifestPage({ baseUrl: host, name: q.name, appUrl: baseUrl(), state, allowFixes: q.fixes === '1' })
})

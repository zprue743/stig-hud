import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { createToken } from '../../repos/tokens'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { ForbiddenError } from '../../utils/errors'

const Body = z.object({
  name: z.string().trim().min(1).max(60),
  expiresInDays: z.number().int().min(1).max(365).default(90),
  /** Lets an agent start scans with it, which spends the AI provider's credits. */
  canStartScans: z.boolean().default(false),
})

/** Makes a personal API token (spec 12.2). The value is in this answer and nowhere else. */
export default definePolicy('signed_in', async (event, ctx) => {
  if (ctx.viaToken) throw new ForbiddenError('Sign in to ASTRA to manage tokens. A token cannot make another.')
  const body = await readValidatedBody(event, Body.parse)
  const made = await createToken(ctx.db, ctx.user.id, body)
  await audit(ctx.db, ctx.user.id, 'token.created', made.id, { name: body.name, canStartScans: body.canStartScans, expiresAt: made.expiresAt.toISOString() })
  return { ...made, name: body.name, canStartScans: body.canStartScans }
})

import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { AWS_AUTH_KINDS } from '@astra/ai'
import { updateProvider, type AwsInput } from '../../repos/providers'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'
import { idParam } from '../../utils/scope'

const Aws = z.object({
  region: z.string().trim().max(40),
  auth: z.enum(AWS_AUTH_KINDS as [string, ...string[]]),
  accessKeyId: z.string().trim().max(200).optional(),
  secretAccessKey: z.string().trim().max(500).optional(),
  endpoint: z.string().trim().max(300).optional(),
  fips: z.boolean().optional(),
})

const Body = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  baseUrl: z.string().trim().max(500).optional(),
  apiKey: z.string().trim().max(500).nullable().optional(),
  aws: Aws.optional(),
})

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const { provider, keyChanged } = await updateProvider(db, idParam(event), { ...body, aws: body.aws as AwsInput | undefined })
  await audit(db, user.id, keyChanged ? 'provider.key_changed' : 'provider.updated', provider.id, { name: provider.name, keyLast4: provider.keyLast4, ...(provider.aws ? { region: provider.aws.region, signIn: provider.aws.auth } : {}) })
  await publish(db, { type: 'settings.changed', teamId: null, area: 'providers' })
  return provider
})

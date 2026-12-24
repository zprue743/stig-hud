import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'
import { AWS_AUTH_KINDS, PROVIDER_KINDS } from '@astra/ai'
import { addProvider, type AwsInput } from '../../repos/providers'

const Aws = z.object({
  region: z.string().trim().max(40),
  auth: z.enum(AWS_AUTH_KINDS as [string, ...string[]]),
  accessKeyId: z.string().trim().max(200).optional(),
  secretAccessKey: z.string().trim().max(500).optional(),
  endpoint: z.string().trim().max(300).optional(),
  fips: z.boolean().optional(),
})

const Body = z.object({
  kind: z.enum(PROVIDER_KINDS as [string, ...string[]]),
  name: z.string().trim().max(80).optional(),
  baseUrl: z.string().trim().max(500).optional(),
  apiKey: z.string().trim().max(500).optional(),
  aws: Aws.optional(),
})

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const provider = await addProvider(db, { ...body, kind: body.kind as (typeof PROVIDER_KINDS)[number], aws: body.aws as AwsInput | undefined })
  await audit(db, user.id, 'provider.added', provider.id, { kind: provider.kind, name: provider.name, keyLast4: provider.keyLast4, ...(provider.aws ? { region: provider.aws.region, signIn: provider.aws.auth } : {}) })
  await publish(db, { type: 'settings.changed', teamId: null, area: 'providers' })
  return provider
})

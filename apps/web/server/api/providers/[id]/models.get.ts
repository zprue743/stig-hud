import { createError } from 'h3'
import { refreshModels } from '../../../repos/providers'
import { definePolicy } from '../../../utils/access'
import { NotFoundError } from '../../../utils/errors'
import { idParam } from '../../../utils/scope'

/** The models the saved key can use, read from the provider now. */
export default definePolicy('installation.manage', async (event, { db }) => {
  try {
    return { models: await refreshModels(db, idParam(event)) }
  } catch (e) {
    if (e instanceof NotFoundError) throw e
    throw createError({ statusCode: 502, statusMessage: (e as Error).message })
  }
})

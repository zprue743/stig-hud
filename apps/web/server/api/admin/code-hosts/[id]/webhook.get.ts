import { setResponseHeader } from 'h3'
import { webhookDetails } from '../../../../repos/triggers'
import { definePolicy } from '../../../../utils/access'
import { idParam } from '../../../../utils/scope'

/** The address and secret to give the code host when a webhook has to be added by hand. Admins only; never cached. */
export default definePolicy('installation.manage', async (event, ctx) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  return webhookDetails(ctx.db, idParam(event))
})

import { HOST_KINDS } from '../../../codehost'
import { listCodeHosts } from '../../../repos/codehosts'
import { definePolicy } from '../../../utils/access'

export default definePolicy('installation.manage', async (_event, { db }) => ({ hosts: await listCodeHosts(db), kinds: HOST_KINDS }))

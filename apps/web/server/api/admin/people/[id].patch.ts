import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { updatePerson } from '../../../repos/grants'
import { definePolicy } from '../../../utils/access'
import { idParam } from '../../../utils/scope'
import { audit } from '../../../utils/audit'
import { publish } from '../../../utils/bus'

const Body = z.object({ isAdmin: z.boolean().optional(), active: z.boolean().optional() })

export default definePolicy('installation.manage', async (event, { db, user }) => {
  const body = await readValidatedBody(event, Body.parse)
  const person = await updatePerson(db, idParam(event), body)
  await audit(db, user.id, 'person.updated', person.login, body)
  await publish(db, { type: 'settings.changed', teamId: null, area: 'roles' })
  return person
})

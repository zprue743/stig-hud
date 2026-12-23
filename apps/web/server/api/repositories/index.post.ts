import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { createRepository } from '../../repos/teams'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'

const Body = z.object({ teamId: z.uuid(), fullPath: z.string().trim().min(1).max(200).regex(/^[\w.\-/ ]+$/, 'Use letters, digits, dots, dashes and slashes.') })

/**
 * Adds a repository that is tracked by hand, with no code host behind it, so it exposes no code.
 * Connecting one on a code host goes through the code-host routes, which check the caller's right to it.
 */
export default definePolicy('repository.connect', async (event, { db, user, requireTeam }) => {
  const body = await readValidatedBody(event, Body.parse)
  requireTeam(body.teamId)
  const id = await createRepository(db, body)
  await audit(db, user.id, 'repository.added', body.fullPath, { repositoryId: id }, body.teamId)
  await publish(db, { type: 'repository.changed', teamId: body.teamId, repositoryId: id })
  return { id }
})

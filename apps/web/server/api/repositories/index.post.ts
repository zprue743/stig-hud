import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { findRemote } from '../../repos/codehosts'
import { createRepository } from '../../repos/teams'
import { definePolicy } from '../../utils/access'
import { audit } from '../../utils/audit'
import { publish } from '../../utils/bus'
import { ForbiddenError } from '../../utils/errors'

const Body = z.object({
  teamId: z.uuid(),
  fullPath: z.string().trim().min(1).max(200).regex(/^[\w.\-/ ]+$/, 'Use letters, digits, dots, dashes and slashes.'),
  codeHostId: z.uuid().optional(),
})

/**
 * Adds a repository to a team. With no code host it is tracked by hand and exposes no code.
 * With one, the repository must be reachable through that connection, and until people can link
 * their own account on the host to prove their access, only an admin may connect it.
 */
export default definePolicy('repository.connect', async (event, { db, user, requireTeam }) => {
  const body = await readValidatedBody(event, Body.parse)
  requireTeam(body.teamId)
  let remote: { externalId: string; fullPath: string; defaultBranch: string } | null = null
  if (body.codeHostId) {
    if (!user.isAdmin) throw new ForbiddenError('Only an admin can connect a repository on a code host.')
    remote = await findRemote(db, body.codeHostId, body.fullPath)
  }
  const id = await createRepository(db, remote ? { teamId: body.teamId, codeHostId: body.codeHostId, ...remote } : { teamId: body.teamId, fullPath: body.fullPath })
  await audit(db, user.id, 'repository.added', remote?.fullPath ?? body.fullPath, { repositoryId: id, codeHostId: body.codeHostId ?? null }, body.teamId)
  await publish(db, { type: 'repository.changed', teamId: body.teamId, repositoryId: id })
  return { id }
})

import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { addMember } from '../../../../repos/grants'
import { definePolicy } from '../../../../utils/access'
import { idParam } from '../../../../utils/scope'
import { audit } from '../../../../utils/audit'
import { authMode } from '../../../../utils/config'
import { ConflictError } from '../../../../utils/errors'
import { publish } from '../../../../utils/bus'

const Body = z.object({ login: z.string().trim().min(1).max(100), role: z.enum(['report_reader', 'viewer', 'reviewer', 'lead']) })

export default definePolicy('team.manage', async (event, { db, user, requireTeam }) => {
  const teamId = idParam(event)
  requireTeam(teamId)
  const body = await readValidatedBody(event, Body.parse)
  const r = await addMember(db, { teamId, login: body.login, role: body.role, by: user.id })
  if (r.kind === 'invitation' && authMode() === 'oidc') {
    // With OIDC, a person who has never signed in gets access through a group, not an invitation.
    const { removeInvitation } = await import('../../../../repos/grants')
    await removeInvitation(db, r.id)
    throw new ConflictError('That person has not signed in yet. Add them to a mapped group in your identity provider, or ask them to sign in first.')
  }
  await audit(db, user.id, r.kind === 'grant' ? 'grant.added' : 'invitation.sent', body.login, { role: body.role }, teamId)
  await publish(db, { type: 'settings.changed', teamId: null, area: 'roles' })
  return r
})

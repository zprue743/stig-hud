import { eq } from 'drizzle-orm'
import { ChecklistFormatError, can, type Access, type Action } from '@astra/core'
import { createError, defineEventHandler, getMethod, getRequestHeader, type EventHandlerRequest, type H3Event } from 'h3'
import { ZodError } from 'zod'
import { CodeHostError } from '../codehost/types'
import { getDb, type Db } from '../db/client'
import { repositories } from '../db/schema'
import { loadAuth, UnauthorizedError, type Auth, type SessionUser } from './auth'
import type { TokenGrant } from '../repos/tokens'
import { ProviderConfigError } from '@astra/ai'
import { NotScannableError } from '@astra/ai'
import { BadRequestError, CitationsInvalidError, ConfirmationRequiredError, ConflictError, DecisionInvalidError, ForbiddenError, ModelUnavailableError, NotFoundError, ProviderRuleError, RoleNotConfiguredError } from './errors'

/** `signed_in` is for routes any signed-in person may call, such as their own profile. */
export type PolicyAction = Action | 'signed_in'

export interface PolicyContext {
  db: Db
  user: SessionUser
  access: Access
  /** Team IDs the caller may take the route's action in (or another action, when given). */
  teamIds(action?: Action): string[]
  /** 404 when the caller cannot see the team, 403 when they can but may not take the action. */
  requireTeam(teamId: string, action?: Action): void
  /** The caller used an API token, not a signed-in session. */
  viaToken: boolean
  /** The token the request carried, if any. */
  token: TokenGrant | null
}

export function visibleTeamIds(access: Access): string[] {
  return Object.keys(access.teams)
}

function checkTeam(access: Access, action: Action, teamId: string): void {
  if (!(teamId in access.teams)) throw new NotFoundError()
  if (!can(access, action, teamId)) throw new ForbiddenError()
}

/** Maps the errors repositories throw to HTTP answers. One place, so every route answers alike. */
export function toHttpError(e: unknown): unknown {
  if (e instanceof UnauthorizedError) return createError({ statusCode: 401, statusMessage: e.message })
  if (e instanceof ForbiddenError) return createError({ statusCode: 403, statusMessage: e.message })
  if (e instanceof NotFoundError) return createError({ statusCode: 404, statusMessage: e.message })
  if (e instanceof BadRequestError) return createError({ statusCode: 400, statusMessage: e.message })
  if (e instanceof ConflictError) return createError({ statusCode: 409, statusMessage: e.message, data: e.data })
  if (e instanceof DecisionInvalidError) return createError({ statusCode: 422, statusMessage: e.message, data: { errors: e.errors } })
  if (e instanceof CitationsInvalidError) return createError({ statusCode: 422, statusMessage: e.message, data: { citations: e.citations } })
  if (e instanceof CodeHostError) return createError({ statusCode: e.code === 'rate_limited' ? 429 : e.code === 'unreachable' ? 502 : 422, statusMessage: e.message })
  if (e instanceof ConfirmationRequiredError) return createError({ statusCode: 409, statusMessage: e.message, data: { confirm: true, groupIds: e.groupIds } })
  if (e instanceof NotScannableError) return createError({ statusCode: 422, statusMessage: e.message, data: { groupIds: e.groupIds } })
  if (e instanceof ModelUnavailableError) return createError({ statusCode: 409, statusMessage: e.message })
  if (e instanceof ProviderRuleError || e instanceof RoleNotConfiguredError) return createError({ statusCode: 422, statusMessage: e.message })
  if (e instanceof ProviderConfigError) return createError({ statusCode: 400, statusMessage: e.message })
  if (e instanceof ChecklistFormatError) return createError({ statusCode: 400, statusMessage: e.message })
  if (e instanceof ZodError) return createError({ statusCode: 400, statusMessage: 'The request is not valid.', data: { issues: e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } })
  return e
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** Signed-in person, with the CSRF check for anything that changes state. Throws 401 or 403. */
export async function authenticate(event: H3Event, db: Db = getDb()): Promise<Auth> {
  const auth = await loadAuth(event, db)
  if (!auth) throw new UnauthorizedError()
  // A token is sent on purpose by its holder, never by a browser on its own, so it needs no CSRF check.
  if (!auth.token && MUTATING.has(getMethod(event)) && getRequestHeader(event, 'x-csrf-token') !== auth.csrf) {
    throw new ForbiddenError('This request did not come from the ASTRA page. Reload and try again.')
  }
  return auth
}

/** Checks one action, for one team when given. 401 signed out, 404 team not visible, 403 role too low. */
export async function authorize(event: H3Event, action: Action, teamId?: string): Promise<Access> {
  const { access } = await authenticate(event)
  if (teamId !== undefined) checkTeam(access, action, teamId)
  else if (!can(access, action)) throw new ForbiddenError()
  return access
}

/** The team a repository belongs to. 404 when the caller cannot see that team, the same as a missing repository. */
export async function teamOfRepository(db: Db, repositoryId: string, access: Access): Promise<string> {
  const [r] = await db.select({ teamId: repositories.teamId }).from(repositories).where(eq(repositories.id, repositoryId))
  if (!r || !(r.teamId in access.teams)) throw new NotFoundError()
  return r.teamId
}

export interface PolicyOptions {
  /**
   * Lets a request that carries an API token use this route although it changes something. Off unless
   * said. `start_scans` lets in only a token whose owner allowed it to start scans.
   */
  tokenMayWrite?: boolean | 'start_scans'
}

/**
 * Every API route is written with this. It names the action the route needs, refuses callers who
 * could not take that action in any team, and hands the route what it needs to check the exact team.
 */
export function definePolicy<T>(action: PolicyAction, handler: (event: H3Event<EventHandlerRequest>, ctx: PolicyContext) => T | Promise<T>, options: PolicyOptions = {}) {
  return defineEventHandler(async (event) => {
    try {
      const db = getDb()
      const { user, access, token } = await authenticate(event, db)
      // A token reads what its owner can read. It changes nothing unless the route says a token may,
      // so an agent can never accept its own proposal or set a status: a person in the browser decides.
      if (token && MUTATING.has(getMethod(event)) && !options.tokenMayWrite) {
        throw new ForbiddenError('An API token can read and propose, nothing more. Sign in to ASTRA to do this.')
      }
      if (token && options.tokenMayWrite === 'start_scans' && !token.canStartScans) {
        throw new ForbiddenError('This API token may not start scans. Its owner can make one that may in ASTRA, under "API tokens".')
      }
      if (action !== 'signed_in' && !can(access, action)) throw new ForbiddenError()
      const routeAction = action === 'signed_in' ? undefined : action
      return await handler(event, {
        db, user, access, viaToken: token !== undefined, token: token ?? null,
        teamIds: (a = routeAction) => (a ? visibleTeamIds(access).filter((t) => can(access, a, t)) : visibleTeamIds(access)),
        requireTeam: (teamId, a = routeAction) => checkTeam(access, a ?? 'report.read', teamId),
      })
    } catch (e) {
      throw toHttpError(e)
    }
  })
}

/** For the few routes that work signed out: health, the sign-in flow and the page bootstrap. */
export function definePublic<T>(handler: (event: H3Event<EventHandlerRequest>, db: Db) => T | Promise<T>) {
  return defineEventHandler(async (event) => {
    try {
      return await handler(event, getDb())
    } catch (e) {
      throw toHttpError(e)
    }
  })
}

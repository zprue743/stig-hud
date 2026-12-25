import type { DecisionError } from '@astra/core'

/** Errors the repositories throw. The API layer maps each to a status code in one place. */
export class ForbiddenError extends Error {
  constructor(message = 'You do not have access to do that.') { super(message); this.name = 'ForbiddenError' }
}
/** Someone proved who they are but may not come in. `reason` is a code the sign-in page has words for. */
export class SignInRefusedError extends ForbiddenError {
  constructor(public readonly reason: 'deactivated' | 'no_mapped_group' | 'no_grant', message: string) { super(message); this.name = 'SignInRefusedError' }
}
export class NotFoundError extends Error {
  constructor(message = 'Not found.') { super(message); this.name = 'NotFoundError' }
}
/** The request is well formed but asks for something the rules do not allow: answered with 400. */
export class BadRequestError extends Error {
  constructor(message: string) { super(message); this.name = 'BadRequestError' }
}
export class ConflictError extends Error {
  constructor(message: string, public readonly data?: Record<string, unknown>) { super(message); this.name = 'ConflictError' }
}
export class DecisionInvalidError extends Error {
  constructor(public readonly errors: DecisionError[]) { super('The decision is missing required details.'); this.name = 'DecisionInvalidError' }
}

export class RoleNotConfiguredError extends Error {
  constructor(public role: string) {
    super(`No model is chosen for the ${role} job. An admin can choose one under AI providers.`)
    this.name = 'RoleNotConfiguredError'
  }
}
/** A request the provider settings cannot satisfy: answered with 422. */
export class ProviderRuleError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderRuleError'
  }
}

/** The model chosen for a job can no longer be used with the saved key. */
export class ModelUnavailableError extends Error {
  constructor(public role: string, public modelId: string, reason?: string) {
    super(`The ${role} job uses ${modelId}, which the saved key can no longer use${reason ? ` (${reason})` : ''}. An admin can choose another model under AI providers.`)
    this.name = 'ModelUnavailableError'
  }
}

/** The step needs the person to say yes to something specific first. `groupIds` are the rules it is about. */
export class ConfirmationRequiredError extends Error {
  constructor(message: string, public groupIds: string[]) {
    super(message)
    this.name = 'ConfirmationRequiredError'
  }
}

/** A proposal from outside whose evidence does not hold up against the code (spec 12.2). */
export class CitationsInvalidError extends Error {
  constructor(message: string, public citations: { path: string; startLine: number; reason: string }[]) { super(message); this.name = 'CitationsInvalidError' }
}

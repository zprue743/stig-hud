import type { DecisionError } from '@astra/core'

/** Errors the repositories throw. The API layer maps each to a status code in one place. */
export class ForbiddenError extends Error {
  constructor(message = 'You do not have access to do that.') { super(message); this.name = 'ForbiddenError' }
}
export class NotFoundError extends Error {
  constructor(message = 'Not found.') { super(message); this.name = 'NotFoundError' }
}
export class ConflictError extends Error {
  constructor(message: string, public readonly data?: Record<string, unknown>) { super(message); this.name = 'ConflictError' }
}
export class DecisionInvalidError extends Error {
  constructor(public readonly errors: DecisionError[]) { super('The decision is missing required details.'); this.name = 'DecisionInvalidError' }
}

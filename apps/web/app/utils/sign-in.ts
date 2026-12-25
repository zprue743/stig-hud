/** Why a sign-in did not work, in words for the sign-in page. The server sends only the code, so an address cannot put text on the page. */
export const SIGN_IN_ERRORS = {
  cancelled: 'The sign-in was cancelled, or your organization does not let you use ASTRA.',
  expired: 'The sign-in took too long or was opened twice. Try again.',
  unreachable: 'The sign-in service did not answer. Try again in a moment.',
  rejected: 'The sign-in service did not accept the request. If it keeps happening, tell an ASTRA admin.',
  unverified: 'The answer from the sign-in service could not be verified. Tell an ASTRA admin.',
  deactivated: 'This account has been deactivated. Ask an ASTRA admin.',
  no_mapped_group: 'You are signed in to your organization, but none of your groups has access to ASTRA. Ask an ASTRA admin.',
  no_grant: 'You do not have access to ASTRA yet. Ask a team lead or an ASTRA admin to invite you.',
  failed: 'The sign-in did not work. Try again.',
} as const
export type SignInErrorCode = keyof typeof SIGN_IN_ERRORS

export const signInErrorText = (code: unknown): string => (typeof code === 'string' && code ? (Object.hasOwn(SIGN_IN_ERRORS, code) ? SIGN_IN_ERRORS[code as SignInErrorCode] : SIGN_IN_ERRORS.failed) : '')

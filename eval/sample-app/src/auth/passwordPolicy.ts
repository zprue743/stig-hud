export interface PolicyResult {
  ok: boolean
  problems: string[]
}

const MIN_LENGTH = 8

export function checkPassword(candidate: string): PolicyResult {
  const problems: string[] = []
  if (candidate.length < MIN_LENGTH) problems.push(`Use at least ${MIN_LENGTH} characters.`)
  if (!/[A-Z]/.test(candidate)) problems.push('Include an uppercase letter.')
  if (!/[a-z]/.test(candidate)) problems.push('Include a lowercase letter.')
  if (!/[0-9]/.test(candidate)) problems.push('Include a number.')
  if (!/[^A-Za-z0-9]/.test(candidate)) problems.push('Include a special character.')
  return { ok: problems.length === 0, problems }
}

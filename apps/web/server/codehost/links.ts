import type { CodeHostKind } from './types'

/** Where a person can open a commit or a pull/merge request on the code host's own site. */
export function webLinks(kind: CodeHostKind, baseUrl: string, fullPath: string) {
  const root = `${baseUrl.replace(/\/+$/, '')}/${fullPath.split('/').map(encodeURIComponent).join('/')}`
  return kind === 'gitlab'
    ? { commit: (sha: string) => `${root}/-/commit/${sha}`, changeRequest: (n: number) => `${root}/-/merge_requests/${n}` }
    : { commit: (sha: string) => `${root}/commit/${sha}`, changeRequest: (n: number) => `${root}/pull/${n}` }
}

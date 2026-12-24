import type { Role } from '@astra/core'

export interface RepoInfo { id: string; teamId: string; teamName: string; fullPath: string; codeHostId: string | null; role: Role }
export interface ChecklistRow { id: string; state: string; benchmarkVersionId: string; createdAt: string; version: number; release: number; ruleCount: number }

/** The repository named in the route and its checklists. Pages under /repos/[repo] start here. */
export async function useRepoChecklist() {
  const route = useRoute()
  const repoId = String(route.params.repo)
  const { allowed } = useSession()
  // Both requests start before the first await: composables need the app context, which an await inside a composable loses.
  // A report reader may not list checklists; that request then fails and the list stays empty.
  const repoReq = useFetch<RepoInfo>(`/api/repositories/${repoId}`, { key: `repo-${repoId}` })
  const listsReq = useFetch<ChecklistRow[]>('/api/checklists', { query: { repositoryId: repoId }, key: `checklists-${repoId}`, default: () => [] })
  const { data: repo, error } = repoReq
  const { data: lists, refresh } = listsReq
  await Promise.all([repoReq, listsReq])
  if (error.value || !repo.value) throw createError({ statusCode: 404, statusMessage: 'That repository was not found.', fatal: true })
  const teamId = repo.value.teamId
  const canRead = allowed('team.read', teamId)
  const active = computed(() => lists.value.find((c) => c.state === 'active') ?? null)
  return {
    repoId, repo: repo as Ref<RepoInfo>, lists, active, refresh, base: `/repos/${repoId}`, canRead,
    canDecide: allowed('item.decide', teamId), canScan: allowed('scan.run', teamId), canFix: allowed('fix.draft', teamId), canManage: allowed('team.manage', teamId), canImport: allowed('checklist.import', teamId), canExport: allowed('checklist.export', teamId),
  }
}

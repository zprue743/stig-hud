import { can, type Access, type Action, type Marking, type Role } from '@astra/core/browser'

export interface Boot {
  marking: Marking
  markingLocked: boolean
  authMode: 'github' | 'oidc' | 'dev'
  signInReady: boolean
  user: { id: string; login: string; name: string; email: string; isAdmin: boolean } | null
  csrf: string | null
  teams: { id: string; name: string; role: Role }[]
  /** Where the live event stream stood when this was read. The first connection starts from here. */
  live: string | null
}

/** Who is signed in and what they can reach. Loaded once per page load on the server and kept in page state. */
export function useSession() {
  const boot = useState<Boot | null>('boot', () => null)
  async function load(): Promise<Boot> {
    boot.value = await useRequestFetch()<Boot>('/api/bootstrap')
    return boot.value
  }
  const access = computed<Access>(() => ({
    userId: boot.value?.user?.id ?? '',
    isAdmin: boot.value?.user?.isAdmin ?? false,
    teams: Object.fromEntries((boot.value?.teams ?? []).map((t) => [t.id, t.role])),
  }))
  /** For drawing only. The server decides again on every request. */
  const allowed = (action: Action, teamId?: string) => can(access.value, action, teamId)
  /** True when every role the person holds is report reader: they get the reporting view only. */
  const reportOnly = computed(() => !access.value.isAdmin && boot.value !== null && boot.value.teams.length > 0 && boot.value.teams.every((t) => t.role === 'report_reader'))
  return { boot, load, access, allowed, reportOnly }
}

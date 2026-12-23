import type { Role } from './types'

/** What one person may do: the admin flag and their highest role in each team they can see. */
export interface Access { userId: string; isAdmin: boolean; teams: Record<string, Role> }

export type Action =
  | 'report.read' | 'poam.export' | 'team.read' | 'checklist.export'
  | 'item.decide' | 'scan.run' | 'fix.draft' | 'checklist.import'
  | 'team.manage' | 'repository.connect' | 'repository.move'
  | 'library.read' | 'installation.manage'
export type TeamAction = Exclude<Action, 'library.read' | 'installation.manage' | 'repository.move'>

export const ROLES: readonly Role[] = ['report_reader', 'viewer', 'reviewer', 'lead']
export const ROLE_LABEL: Record<Role, string> = { report_reader: 'Report reader', viewer: 'Viewer', reviewer: 'Reviewer', lead: 'Team lead' }
const rank = (r: Role) => ROLES.indexOf(r)

/** The lowest role that may take each team action (spec section 5A.2). */
export const MIN_ROLE: Record<TeamAction, Role> = {
  'report.read': 'report_reader',
  'poam.export': 'report_reader',
  'team.read': 'viewer',
  'checklist.export': 'viewer',
  'item.decide': 'reviewer',
  'scan.run': 'reviewer',
  'fix.draft': 'reviewer',
  'checklist.import': 'reviewer',
  'team.manage': 'lead',
  'repository.connect': 'lead',
}

/**
 * The one place that decides. With a team, asks about that team. Without one, a team action
 * asks whether the person may do it in any team, which is what a route checks before it knows the record.
 */
export function can(access: Access, action: Action, teamId?: string): boolean {
  if (access.isAdmin) return true
  if (action === 'installation.manage' || action === 'repository.move') return false
  const roles = teamId === undefined ? Object.values(access.teams) : access.teams[teamId] ? [access.teams[teamId]] : []
  if (action === 'library.read') return Object.keys(access.teams).length > 0
  const need = rank(MIN_ROLE[action])
  return roles.some((r) => rank(r) >= need)
}

export function highestRole(roles: Role[]): Role | null {
  return roles.reduce<Role | null>((best, r) => (best === null || rank(r) > rank(best) ? r : best), null)
}

/** Folds a person's grants into one role per existing team. A grant with a null team applies to every team. */
export function effectiveAccess(input: { userId?: string; isAdmin: boolean; grants: { teamId: string | null; role: Role }[]; teamIds: string[] }): Access {
  const teams: Record<string, Role> = {}
  for (const teamId of input.teamIds) {
    const role = highestRole(input.grants.filter((g) => g.teamId === null || g.teamId === teamId).map((g) => g.role))
    if (role) teams[teamId] = role
  }
  return { userId: input.userId ?? '', isAdmin: input.isAdmin, teams }
}

export interface GroupMapping { groupPath: string; teamId: string | null; role: Role | 'admin' }

/** Turns identity-provider groups into grants. Group names are compared exactly, case included. */
export function grantsFromGroups(groups: string[], mappings: GroupMapping[]): { isAdmin: boolean; grants: { teamId: string | null; role: Role }[] } {
  const mine = new Set(groups)
  const out = { isAdmin: false, grants: [] as { teamId: string | null; role: Role }[] }
  for (const m of mappings) {
    if (!mine.has(m.groupPath)) continue
    if (m.role === 'admin') out.isAdmin = true
    else if (!out.grants.some((g) => g.teamId === m.teamId && g.role === m.role)) out.grants.push({ teamId: m.teamId, role: m.role })
  }
  return out
}

import { ROLE_LABEL, ROLES, type Role } from '@astra/core/browser'

export const roleOptions = ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))
export const roleLabel = (r: string) => (r === 'admin' ? 'Admin' : (ROLE_LABEL[r as Role] ?? r))
export const ROLE_HELP: Record<Role, string> = {
  report_reader: 'Sees the plain-language report and can download it and the POA&M. Nothing technical.',
  viewer: 'Reads everything in the team and can export. Changes nothing.',
  reviewer: 'Changes statuses, accepts proposals, runs scans and imports checklists.',
  lead: 'Everything a reviewer can, plus the team\'s people, repositories and settings.',
}
export const dateTime = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : 'Never')
export const dateOnly = (d: string | Date | null | undefined) => (d ? new Date(d).toLocaleDateString('en-US', { dateStyle: 'medium' }) : '')

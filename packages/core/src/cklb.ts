import { createHash } from 'node:crypto'
import {
  ChecklistFormatError, intOrNull, lf, parseReleaseInfo, releaseInfo, severityFromFile, statusFromFile,
  type ChecklistDoc, type ParsedChecklist, type TargetInfo,
} from './interchange'
import type { ItemState } from './types'

/** A stable UUID-shaped id from text, so exporting the same checklist twice gives the same file. */
function stableId(text: string): string {
  const h = createHash('sha256').update(text).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}
const stigId = (title: string) => title.replace(/Security Technical Implementation Guide/i, 'STIG').trim().replace(/[^A-Za-z0-9]+/g, '_')

/** STIG Viewer 3 checklist (JSON). */
export function exportCklb(doc: ChecklistDoc): string {
  const items = new Map(doc.items.map((i) => [i.groupId, i]))
  const key = `${doc.benchmarkTitle}|${doc.version}|${doc.release}|${doc.target.hostName}|${doc.target.fqdn}`
  const stigUuid = stableId(`stig|${key}`)
  const out = {
    title: doc.target.hostName ? `${doc.target.hostName} ${stigId(doc.benchmarkTitle)}` : stigId(doc.benchmarkTitle),
    id: stableId(`checklist|${key}`),
    cklb_version: '1.0',
    active: false,
    mode: 1,
    has_path: false,
    target_data: {
      target_type: 'Computing',
      host_name: doc.target.hostName,
      ip_address: '',
      mac_address: '',
      fqdn: doc.target.fqdn,
      comments: doc.target.comments,
      role: doc.target.role || 'None',
      is_web_database: false,
      technology_area: '',
      web_db_site: '',
      web_db_instance: '',
      classification: null,
    },
    stigs: [{
      stig_name: doc.benchmarkTitle,
      display_name: doc.benchmarkTitle.replace(/\s*Security Technical Implementation Guide/i, ''),
      stig_id: stigId(doc.benchmarkTitle),
      release_info: releaseInfo(doc),
      version: String(doc.version),
      uuid: stigUuid,
      reference_identifier: '',
      size: 12,
      rules: doc.rules.map((r) => {
        const i = items.get(r.groupId)
        return {
          uuid: stableId(`rule|${key}|${r.groupId}`),
          stig_uuid: stigUuid,
          group_id_src: r.groupId,
          group_tree: [{ id: r.groupId, title: r.groupId, description: '<GroupDescription></GroupDescription>' }],
          group_id: r.groupId,
          severity: r.severity,
          group_title: r.title,
          rule_id_src: r.ruleId,
          rule_id: r.ruleId.replace(/_rule$/, ''),
          rule_version: r.stigId,
          rule_title: r.title,
          fix_text: r.fixText,
          weight: '10.0',
          check_content: r.checkText,
          check_content_ref: { href: '', name: 'M' },
          classification: 'Unclassified',
          discussion: r.discussion,
          false_positives: '',
          false_negatives: '',
          documentable: 'false',
          security_override_guidance: '',
          potential_impacts: '',
          third_party_tools: '',
          ia_controls: '',
          responsibility: '',
          mitigations: '',
          mitigation_control: '',
          legacy_ids: r.legacyIds,
          ccis: r.ccis,
          reference_identifier: '',
          target_key: null,
          stig_ref: `${doc.benchmarkTitle} :: Version ${doc.version}, ${releaseInfo(doc)}`,
          status: i?.status ?? 'not_reviewed',
          overrides: i?.severityOverride ? { severity: { severity: i.severityOverride, reason: i.overrideJustification } } : {},
          comments: lf(i?.comments),
          finding_details: lf(i?.findingDetails),
        }
      }),
    }],
  }
  return `${JSON.stringify(out, null, 2)}\n`
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export function parseCklb(text: string): ParsedChecklist[] {
  let root: Json
  try {
    root = obj(JSON.parse(text))
  } catch {
    throw new ChecklistFormatError('The .cklb file is not valid JSON.')
  }
  if (!Array.isArray(root.stigs)) throw new ChecklistFormatError('This JSON file is not a STIG Viewer checklist: it has no "stigs" list.')
  const td = obj(root.target_data)
  const target: TargetInfo = { hostName: str(td.host_name), fqdn: str(td.fqdn), role: str(td.role) || 'None', comments: lf(td.comments) }
  return root.stigs.map((s) => {
    const stig = obj(s)
    const ruleIds: Record<string, string> = {}
    const items: ItemState[] = (Array.isArray(stig.rules) ? stig.rules : []).map((r) => {
      const rule = obj(r)
      const sev = obj(obj(rule.overrides).severity)
      const severityOverride = severityFromFile(sev.severity)
      const groupId = str(rule.group_id) || str(rule.group_id_src)
      const ruleId = str(rule.rule_id_src) || str(rule.rule_id)
      if (groupId && ruleId) ruleIds[groupId] = ruleId
      return {
        groupId,
        status: statusFromFile(rule.status),
        findingDetails: lf(rule.finding_details),
        comments: lf(rule.comments),
        severityOverride,
        overrideJustification: severityOverride ? lf(sev.reason) : '',
        needsRereview: false,
      }
    }).filter((i) => i.groupId)
    return {
      format: 'cklb' as const,
      benchmarkTitle: str(stig.stig_name) || str(stig.display_name),
      version: intOrNull(stig.version),
      release: parseReleaseInfo(stig.release_info),
      target,
      items,
      ruleIds,
    }
  })
}

import { XMLParser, XMLValidator } from 'fast-xml-parser'
import {
  ChecklistFormatError, CKL_STATUS, intOrNull, lf, parseReleaseInfo, releaseInfo, severityFromFile, statusFromFile,
  type ChecklistDoc, type ParsedChecklist, type TargetInfo,
} from './interchange'
import type { ItemState } from './types'

const esc = (s: string) => lf(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const tag = (name: string, value: string, indent: string) => `${indent}<${name}>${esc(value)}</${name}>\n`

/** STIG Viewer 2 checklist (XML). */
export function exportCkl(doc: ChecklistDoc): string {
  const items = new Map(doc.items.map((i) => [i.groupId, i]))
  const stigId = doc.benchmarkTitle.replace(/Security Technical Implementation Guide/i, 'STIG').trim().replace(/[^A-Za-z0-9]+/g, '_')
  let x = '<?xml version="1.0" encoding="UTF-8"?>\n<!--DISA STIG Viewer :: 2.17-->\n<CHECKLIST>\n\t<ASSET>\n'
  const asset: [string, string][] = [
    ['ROLE', doc.target.role || 'None'], ['ASSET_TYPE', 'Computing'], ['MARKING', ''], ['HOST_NAME', doc.target.hostName], ['HOST_IP', ''],
    ['HOST_MAC', ''], ['HOST_FQDN', doc.target.fqdn], ['TARGET_COMMENT', doc.target.comments], ['TECH_AREA', ''], ['TARGET_KEY', ''],
    ['WEB_OR_DATABASE', 'false'], ['WEB_DB_SITE', ''], ['WEB_DB_INSTANCE', ''],
  ]
  for (const [k, v] of asset) x += tag(k, v, '\t\t')
  x += '\t</ASSET>\n\t<STIGS>\n\t\t<iSTIG>\n\t\t\t<STIG_INFO>\n'
  const info: [string, string][] = [
    ['version', String(doc.version)], ['classification', 'UNCLASSIFIED'], ['stigid', stigId],
    ['releaseinfo', releaseInfo(doc)], ['title', doc.benchmarkTitle],
  ]
  for (const [k, v] of info) x += `\t\t\t\t<SI_DATA>\n${tag('SID_NAME', k, '\t\t\t\t\t')}${tag('SID_DATA', v, '\t\t\t\t\t')}\t\t\t\t</SI_DATA>\n`
  x += '\t\t\t</STIG_INFO>\n'
  for (const r of doc.rules) {
    const i = items.get(r.groupId)
    const data: [string, string][] = [
      ['Vuln_Num', r.groupId], ['Severity', r.severity], ['Group_Title', r.title], ['Rule_ID', r.ruleId], ['Rule_Ver', r.stigId],
      ['Rule_Title', r.title], ['Vuln_Discuss', r.discussion], ['Check_Content', r.checkText], ['Fix_Text', r.fixText],
      ['Weight', '10.0'], ['Class', 'Unclass'],
      ['STIGRef', `${doc.benchmarkTitle} :: Version ${doc.version}, ${releaseInfo(doc)}`],
      ...r.legacyIds.map((l): [string, string] => ['LEGACY_ID', l]),
      ...r.ccis.map((c): [string, string] => ['CCI_REF', c]),
    ]
    x += '\t\t\t<VULN>\n'
    for (const [k, v] of data) x += `\t\t\t\t<STIG_DATA>\n${tag('VULN_ATTRIBUTE', k, '\t\t\t\t\t')}${tag('ATTRIBUTE_DATA', v, '\t\t\t\t\t')}\t\t\t\t</STIG_DATA>\n`
    x += tag('STATUS', CKL_STATUS[i?.status ?? 'not_reviewed'], '\t\t\t\t')
    x += tag('FINDING_DETAILS', i?.findingDetails ?? '', '\t\t\t\t')
    x += tag('COMMENTS', i?.comments ?? '', '\t\t\t\t')
    x += tag('SEVERITY_OVERRIDE', i?.severityOverride ?? '', '\t\t\t\t')
    x += tag('SEVERITY_JUSTIFICATION', i?.severityOverride ? i.overrideJustification : '', '\t\t\t\t')
    x += '\t\t\t</VULN>\n'
  }
  return `${x}\t\t</iSTIG>\n\t</STIGS>\n</CHECKLIST>\n`
}

type Node = Record<string, unknown>
const node = (v: unknown): Node => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Node) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v])
/** Leaf text. Text is kept exactly, apart from line endings. */
const text = (v: unknown): string => (typeof v === 'string' ? lf(v) : typeof v === 'number' ? String(v) : '')

export function parseCkl(xml: string): ParsedChecklist[] {
  if (XMLValidator.validate(xml) !== true) throw new ChecklistFormatError('The .ckl file is not well-formed XML.')
  const parser = new XMLParser({
    ignoreAttributes: true, parseTagValue: false, trimValues: false, processEntities: true,
    isArray: (name) => name === 'iSTIG' || name === 'VULN' || name === 'STIG_DATA' || name === 'SI_DATA',
  })
  const root = node(node(parser.parse(xml)).CHECKLIST)
  const stigs = list(node(root.STIGS).iSTIG)
  if (!root.STIGS || stigs.length === 0) throw new ChecklistFormatError('This XML file is not a STIG Viewer checklist: it has no CHECKLIST with STIGS.')
  const a = node(root.ASSET)
  const target: TargetInfo = { hostName: text(a.HOST_NAME).trim(), fqdn: text(a.HOST_FQDN).trim(), role: text(a.ROLE).trim() || 'None', comments: text(a.TARGET_COMMENT) }
  return stigs.map((s) => {
    const stig = node(s)
    const info = new Map(list(node(stig.STIG_INFO).SI_DATA).map((d) => [text(node(d).SID_NAME).trim(), text(node(d).SID_DATA)]))
    const ruleIds: Record<string, string> = {}
    const items: ItemState[] = list(stig.VULN).map((v) => {
      const vuln = node(v)
      const attrs = new Map(list(vuln.STIG_DATA).map((d) => [text(node(d).VULN_ATTRIBUTE).trim(), text(node(d).ATTRIBUTE_DATA)]))
      const severityOverride = severityFromFile(text(vuln.SEVERITY_OVERRIDE))
      const groupId = (attrs.get('Vuln_Num') ?? '').trim()
      const ruleId = (attrs.get('Rule_ID') ?? '').trim()
      if (groupId && ruleId) ruleIds[groupId] = ruleId
      return {
        groupId,
        status: statusFromFile(text(vuln.STATUS)),
        findingDetails: text(vuln.FINDING_DETAILS),
        comments: text(vuln.COMMENTS),
        severityOverride,
        overrideJustification: severityOverride ? text(vuln.SEVERITY_JUSTIFICATION) : '',
        needsRereview: false,
      }
    }).filter((i) => i.groupId)
    return {
      format: 'ckl' as const,
      benchmarkTitle: (info.get('title') ?? '').trim(),
      version: intOrNull(info.get('version')),
      release: parseReleaseInfo(info.get('releaseinfo')),
      target,
      items,
      ruleIds,
    }
  })
}

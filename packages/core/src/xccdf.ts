import { XMLParser } from 'fast-xml-parser'
import { contentHash } from './hash'
import type { ParsedBenchmark, ParsedRule, Severity } from './types'

export class XccdfError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XccdfError'
  }
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => name === 'Group' || name === 'ident' || name === 'fixtext' || name === 'plain-text',
})

const inner = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true })

type Node = Record<string, unknown>

function text(v: unknown): string {
  if (v === undefined || v === null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (typeof v === 'object' && '#text' in (v as Node)) return text((v as Node)['#text'])
  return ''
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** The rule description is XML escaped inside XML. Returns the VulnDiscussion text, or '' when there is none. */
function discussionOf(description: string): string {
  if (!description.includes('VulnDiscussion')) return ''
  try {
    const doc = inner.parse(`<root>${description}</root>`) as { root?: Node }
    const v = doc.root?.VulnDiscussion
    if (typeof v === 'string') return v.trim()
  } catch {
    // fall through to the regex
  }
  const m = /<VulnDiscussion>([\s\S]*?)<\/VulnDiscussion>/.exec(description)
  return m ? decodeEntities(m[1]!).trim() : ''
}

function severityOf(v: string): Severity {
  return v === 'high' || v === 'low' ? v : 'medium'
}

function releaseInfo(plain: unknown): { release: number; releaseDate: string | null } {
  const entries = Array.isArray(plain) ? (plain as Node[]) : []
  const info = entries.find((p) => typeof p === 'object' && p !== null && p['@_id'] === 'release-info')
  const s = text(info)
  const release = /Release:\s*(\d+)/i.exec(s)
  const date = /Benchmark Date:\s*(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{4})/i.exec(s)
  const month = date ? MONTHS[date[2]!.toLowerCase()] : undefined
  return {
    release: release ? Number(release[1]) : 0,
    releaseDate: date && month ? `${date[3]}-${month}-${date[1]!.padStart(2, '0')}` : null,
  }
}

export function parseXccdf(xml: string): ParsedBenchmark {
  let doc: Node
  try {
    doc = parser.parse(xml) as Node
  } catch (e) {
    throw new XccdfError(`This file is not valid XML: ${(e as Error).message}`)
  }
  const bench = doc.Benchmark as Node | undefined
  if (!bench || typeof bench !== 'object') throw new XccdfError('This file is not an XCCDF benchmark: it has no Benchmark element.')

  const rules: ParsedRule[] = []
  for (const group of (bench.Group as Node[] | undefined) ?? []) {
    const rule = group.Rule as Node | undefined
    if (!rule || typeof rule !== 'object') continue
    const idents = (rule.ident as (Node | string)[] | undefined) ?? []
    const bySystem = (suffix: string) =>
      idents.filter((i) => typeof i === 'object' && String(i['@_system'] ?? '').endsWith(suffix)).map((i) => text(i)).filter(Boolean)
    const check = rule.check as Node | undefined
    const base = {
      severity: severityOf(String(rule['@_severity'] ?? '')),
      title: text(rule.title),
      discussion: discussionOf(text(rule.description)),
      checkText: text(check?.['check-content']),
      fixText: ((rule.fixtext as unknown[] | undefined) ?? []).map(text).filter(Boolean).join('\n\n'),
    }
    rules.push({
      groupId: String(group['@_id'] ?? ''),
      ruleId: String(rule['@_id'] ?? ''),
      stigId: text(rule.version),
      ...base,
      ccis: bySystem('/cci'),
      legacyIds: bySystem('/legacy'),
      contentHash: contentHash(base),
    })
  }

  return {
    title: text(bench.title),
    version: Number(text(bench.version)) || 0,
    ...releaseInfo(bench['plain-text']),
    rules,
  }
}

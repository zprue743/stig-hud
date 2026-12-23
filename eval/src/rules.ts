import { readFileSync } from 'node:fs'
import { XMLParser } from 'fast-xml-parser'
import type { Rule } from './types.js'

const text = (v: unknown): string => {
  if (v === undefined || v === null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  if (typeof v === 'object' && '#text' in (v as Record<string, unknown>)) return String((v as Record<string, unknown>)['#text'])
  return ''
}

/** Minimal reader for a DISA XCCDF 1.1 benchmark: enough for the evaluation. The product parser is plan Task 2. */
export function loadRules(xccdfPath: string): Rule[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@',
    parseTagValue: false,
    processEntities: true,
    isArray: (name) => name === 'Group',
  })
  const doc = parser.parse(readFileSync(xccdfPath, 'utf8'))
  const groups = doc.Benchmark?.Group ?? []
  return groups.map((g: Record<string, any>): Rule => {
    const r = g.Rule
    const description = text(r.description)
    const discussion = /<VulnDiscussion>([\s\S]*?)<\/VulnDiscussion>/.exec(description)?.[1] ?? description
    return {
      groupId: g['@id'],
      ruleId: r['@id'],
      stigId: text(r.version),
      severity: r['@severity'],
      title: text(r.title),
      discussion: discussion.trim(),
      check: text(r.check?.['check-content']).trim(),
      fix: text(r.fixtext).trim(),
    }
  })
}

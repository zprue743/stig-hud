import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { CheckMethod } from '@astra/core'
import { parse } from 'yaml'
import { z } from 'zod'

/** The yes, no or unknown answers in a system profile that a rule's applicability can depend on. */
export const FACTS = ['web_ui', 'rest_api', 'soap_or_ws_security', 'saml', 'pki_client_auth', 'password_auth', 'delegated_identity_provider', 'mobile_code', 'file_upload', 'sql_database', 'xml_parsing', 'classified_data', 'pii', 'multi_tier_dmz', 'native_code'] as const
export type Fact = (typeof FACTS)[number]
export type FactValue = 'yes' | 'no' | 'unknown'

export interface RuleOverlay {
  /** The skill whose worker assesses the rule. */
  family: string
  /** The ways the rule's check can be carried out. */
  methods: CheckMethod[]
  /** The rule is not applicable when every fact listed has the value given. */
  notApplicableWhen?: Partial<Record<Fact, 'yes' | 'no'>>
  /** Globs for where the evidence usually is. */
  pathHints?: string[]
}

export interface Pack {
  slug: string
  title: string
  downloadStem: string
  /** By STIG ID, which is stable across releases. */
  overlay: Map<string, RuleOverlay>
  /** Skill text by name, front matter included. */
  skills: Map<string, string>
}

export class PackError extends Error {}

const Meta = z.object({ slug: z.string().min(1), title: z.string().min(1), downloadStem: z.string().min(1) })
const Entry = z.strictObject({
  family: z.string().min(1),
  methods: z.array(z.enum(['code', 'config', 'documents', 'interview'])).min(1),
  notApplicableWhen: z.partialRecord(z.enum(FACTS), z.enum(['yes', 'no'])).optional(),
  pathHints: z.array(z.string()).optional(),
})

/** True when a scan can assess the rule: something in a repository could answer it. */
export function scannable(o: RuleOverlay): boolean {
  return o.methods.includes('code') || o.methods.includes('config')
}

/** True when the profile's facts make the rule not applicable. An unknown or missing fact never does. */
export function notApplicable(o: RuleOverlay, facts: Partial<Record<Fact, FactValue>>): boolean {
  const when = Object.entries(o.notApplicableWhen ?? {})
  return when.length > 0 && when.every(([fact, value]) => facts[fact as Fact] === value)
}

/** Reads a pack directory: `pack.yaml`, `overlay.yaml` and `skills/<name>/SKILL.md`. */
export async function loadPack(dir: string): Promise<Pack> {
  const meta = Meta.parse(parse(await readFile(path.join(dir, 'pack.yaml'), 'utf8')))
  const raw: unknown = parse(await readFile(path.join(dir, 'overlay.yaml'), 'utf8')) ?? {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new PackError(`${meta.slug}: overlay.yaml must map STIG IDs to entries`)
  const overlay = new Map<string, RuleOverlay>()
  for (const [stigId, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = Entry.safeParse(value)
    if (!entry.success) throw new PackError(`${meta.slug}: overlay entry ${stigId} is not valid: ${entry.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`)
    overlay.set(stigId, entry.data)
  }
  const skills = new Map<string, string>()
  const skillsDir = path.join(dir, 'skills')
  for (const d of (await readdir(skillsDir, { withFileTypes: true })).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    skills.set(d.name, await readFile(path.join(skillsDir, d.name, 'SKILL.md'), 'utf8'))
  }
  return { ...meta, overlay, skills }
}

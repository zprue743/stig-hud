/**
 * Drafts packs/<slug>/overlay.draft.yaml from the newest bundled benchmark: for every rule a
 * family, the ways it can be checked, and the system-profile facts that make it not applicable.
 *
 * The draft is made by rules written below, from each rule's own title and check text, so it is
 * repeatable and needs no model or key. It is a starting point: overlay.yaml is the reviewed file
 * the app reads, and the applicability conditions in particular are for a person to approve.
 *
 * Run: pnpm exec jiti scripts/draft-overlay.ts [slug]
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseXccdf, type CheckMethod, type ParsedRule } from '../packages/core/src/index.ts'

const slug = process.argv[2] ?? 'asd'
const packDir = path.join(import.meta.dirname, '..', 'packs', slug)
const catalog = path.join(packDir, 'catalog')
const newest = readdirSync(catalog).filter((f) => f.endsWith('.xml')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop()
if (!newest) throw new Error(`No benchmark in ${catalog}`)
const rules = parseXccdf(readFileSync(path.join(catalog, newest), 'utf8')).rules

// Requirements on people, plans and process: nothing in a repository can show them met.
const PROCESS = /^the (isso|issm|program manager|application development team|site)\b|^the designer must create|^a (software configuration|configuration control board|contingency plan)|^an? .*\bplan\b|\bplans? (must|and procedures)|procedures must|must be registered|\btester\b|test procedures|code coverage|defect tracking|assessed for ia|security flaws must be fixed|coding standards|threat models|decommission|security classification guide|data backup|backup and restoration|recovery procedures|general purpose machine|\(cm\) repository|shared\/group account credentials must be terminated|unnecessary application accounts|approved process to unlock|requirements must be identified and documented|update notifications|hashed prior to deploying|connections between the do[dw] enclave|separate network segment|back up audit records|incident response/i
const processOnly = (r: ParsedRule) => PROCESS.test(r.title)

// Family: the first pattern that matches the title wins, so order matters.
const FAMILIES: [string, RegExp][] = [
  ['asd-audit-logging', /audit|\blog(s|ged|ging)? (records?|events?|files?|the)\b|\blogs\b|time ?stamp|record the username|transaction recovery|report generation/i],
  ['asd-session-management', /session|logoff|log off|logout|cookie|idle|inactivity/i],
  ['asd-input-handling', /injection|input|cross-site|xss|overflow|canonical|\bxml\b|race condition|format string|csrf|request forger|mobile code|validat|upload|command|deserial/i],
  ['asd-authentication', /authenticat|password|\bpiv\b|credential|account|saml|assertion|multifactor|identif|soap|ws[-_ ]security|logon|pki|certificate/i],
  ['asd-cryptography', /crypt|fips|\btls\b|\bssl\b|hash|random|cipher|\bkeys?\b|digital signature|sign(ed|ing)/i],
  ['asd-error-handling', /error|exception|fail(s|ure|ed)?\b|secure state/i],
  ['asd-access-control', /access|authoriz|privilege|\broles?\b|permission|separation of duties|notice and consent|banner|non-repudiation|data mining|discretionary|flow control|execution/i],
  ['asd-data-protection', /data|classified|\bpii\b|confidential|integrity|residual|marking|sensitive|transmi|storage|at rest|memory|security attributes/i],
  ['asd-configuration', /./],
]
const family = (r: ParsedRule) => (processOnly(r) ? 'asd-development-process' : FAMILIES.find(([, re]) => re.test(r.title))![0])

/**
 * Methods. A rule keeps code or config unless it is a process requirement, so anything a
 * repository might answer is still scanned; documents and interview come from the check text.
 */
function methods(r: ParsedRule, _fam: string): CheckMethod[] {
  const t = r.checkText
  const out = new Set<CheckMethod>()
  if (/documentation|design document|security plan|\bssp\b|policy|procedure|\bplan\b|diagram/i.test(t)) out.add('documents')
  if (/interview|ask the|ask for|application (admin|representative)|\bisso\b|\bissm\b|system administrator|program manager/i.test(t)) out.add('interview')
  if (!processOnly(r)) {
    if (/configur|setting|web\.xml|\.config\b|parameter|properties|registry|enabled|disabled|deploy|server|version|ports?\b/i.test(t)) out.add('config')
    if (!out.has('config') || /source code|code review|the code\b|vulnerability scan|scan results|inject|access the application|log ?(on|in) to the application|authenticate|attempt to|observe|browser|proxy|http|request|cookie|session|database|input|error|encrypt|hash|password|log|audit|message|assertion|function/i.test(t)) out.add('code')
  }
  if (out.size === 0) out.add('documents')
  return (['code', 'config', 'documents', 'interview'] as CheckMethod[]).filter((m) => out.has(m))
}

/**
 * Applicability, taken only from sentences in the check text that say when the rule is not
 * applicable, and only where the condition is one of the system-profile facts. Conditions the
 * facts cannot express (public data, SIPRNet-only, a STIG-compliant enterprise account service, and so on)
 * are left for the reviewer to decide rule by rule.
 */
const NA_SENTENCE = /not applicable|\bis NA\b/i
const CONDITIONS: [RegExp, Record<string, 'yes' | 'no'>][] = [
  [/does not (utilize|use) (wss|ws-security)[^.]* or saml/i, { soap_or_ws_security: 'no', saml: 'no' }],
  [/does not (utilize|use) (soap|ws-security)/i, { soap_or_ws_security: 'no' }],
  [/does not (utilize|use) saml/i, { saml: 'no' }],
  [/does not (use|utilize) passwords/i, { password_auth: 'no' }],
  [/does not (contain or utilize|process) xml/i, { xml_parsing: 'no' }],
  [/does not contain mobile code/i, { mobile_code: 'no' }],
  [/not hosted in the do[dw] dmz/i, { multi_tier_dmz: 'no' }],
  [/(does not provide an interface for interactive user access|has no interactive user interface|does not provide a user interface)/i, { web_ui: 'no' }],
]
function notApplicableWhen(r: ParsedRule): { when: Record<string, 'yes' | 'no'>; sentence: string } | null {
  for (const sentence of r.checkText.split(/(?<=[.!?])\s+|\n+/).filter((s) => NA_SENTENCE.test(s))) {
    const hit = CONDITIONS.find(([re]) => re.test(sentence))
    if (hit) return { when: hit[1], sentence: sentence.trim() }
  }
  return null
}

const lines = [
  `# Rule overlay for the ${slug} pack, keyed by STIG ID (stable across releases).`,
  `# Drafted from ${newest} by scripts/draft-overlay.ts. Each notApplicableWhen comes from a sentence in the rule's own check text.`,
]
const counts: Record<string, number> = {}
const review: string[] = []
for (const r of rules) {
  const fam = family(r)
  const m = methods(r, fam)
  const na = notApplicableWhen(r)
  for (const x of m) counts[x] = (counts[x] ?? 0) + 1
  counts[fam] = (counts[fam] ?? 0) + 1
  const when = na ? `, notApplicableWhen: { ${Object.entries(na.when).map(([k, v]) => `${k}: '${v}'`).join(', ')} }` : ''
  lines.push(`${r.stigId}: { family: ${fam}, methods: [${m.join(', ')}]${when} }`)
  if (na) review.push(`| ${r.stigId} | ${r.groupId} | ${r.title.replace(/\|/g, '/').slice(0, 90)} | ${Object.entries(na.when).map(([k, v]) => `${k} is ${v}`).join(' and ')} | ${na.sentence.replace(/\|/g, '/')} |`)
}
writeFileSync(path.join(packDir, 'overlay.draft.yaml'), lines.join('\n') + '\n')
writeFileSync(path.join(packDir, 'applicability-review.md'), [
  '# Applicability conditions to review', '',
  'A rule listed here is proposed as Not applicable, without a model call, when the system profile has the fact shown. Each condition is taken from the sentence quoted from the rule\'s own check text. A wrong condition hides a requirement, so this list is for a person to approve; remove an entry from `overlay.yaml` to turn it off.', '',
  '| STIG ID | Rule | Title | Not applicable when | From the check text |', '| --- | --- | --- | --- | --- |', ...review, '',
].join('\n'))
const scannable = rules.filter((r) => methods(r, family(r)).some((m) => m === 'code' || m === 'config')).length
console.log(`${rules.length} rules from ${newest}; ${scannable} can be scanned, ${rules.length - scannable} are documents or interview only; ${review.length} have an applicability condition`)
console.log(counts)

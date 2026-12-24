import { exportCklb, FACT_QUESTION, FACTS, type ChecklistDoc, type Fact, type FactValue } from '@astra/core'

/**
 * The repository record (spec section 9): the checklist and the system profile as files under
 * `.stig/`, changed only through a pull or merge request. Nothing here carries a time of writing,
 * so an unchanged checklist gives the same bytes and no change is proposed.
 */
export interface RecordProfile { facts: Record<Fact, { value: FactValue; locked: boolean }>; notes: string }
export interface RecordFile { path: string; content: string }
export const RECORD_DIR = '.stig'

const ANSWER: Record<FactValue, string> = { yes: 'Yes', no: 'No', unknown: 'Not known' }
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')

function profileFile(profile: RecordProfile, repository: string): string {
  const lines = [`# System profile of ${repository}`, '', 'What kind of system this is. ASTRA uses these answers to decide which rules apply, and a scan reads them before it reads the code.', '']
  lines.push('## Description', '', profile.notes.trim() || 'Not described yet.', '', '## Answers', '', '| Question | Answer | Source |', '| --- | --- | --- |')
  for (const f of FACTS) {
    const { value, locked } = profile.facts[f]
    lines.push(`| ${cell(FACT_QUESTION[f])} | ${ANSWER[value]} | ${value === 'unknown' ? '' : locked ? 'Set by a reviewer' : 'From the last scan'} |`)
  }
  return `${lines.join('\n')}\n`
}

function readme(doc: ChecklistDoc, slug: string, repository: string): string {
  return `# STIG record of ${repository}

These files are written by ASTRA, the application this team uses to keep its ${doc.benchmarkTitle} checklist.

- \`${slug}.cklb\`: the checklist (Version ${doc.version}, Release ${doc.release}) with the status, finding details and comments of every rule. It opens in STIG Viewer 3.
- \`system-profile.md\`: what kind of system this is, which decides the rules that apply.

They change only through a pull or merge request that ASTRA opens, so the checklist has the same history and review as the code. Do not edit them by hand: the next update would overwrite the edit. Change the answer in ASTRA instead.
`
}

/** The record's files for one checklist, in the order they are listed in a change request. */
export function recordFiles(doc: ChecklistDoc, profile: RecordProfile, meta: { slug: string; repository: string }): RecordFile[] {
  const cklb = exportCklb(doc)
  return [
    { path: `${RECORD_DIR}/${meta.slug}.cklb`, content: cklb.endsWith('\n') ? cklb : `${cklb}\n` },
    { path: `${RECORD_DIR}/system-profile.md`, content: profileFile(profile, meta.repository) },
    { path: `${RECORD_DIR}/README.md`, content: readme(doc, meta.slug, meta.repository) },
  ]
}

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SCAN_RULES } from '../src/pipeline/assess'

const skillsDir = path.join(import.meta.dirname, '../../../packs/asd/skills')
const families = readdirSync(skillsDir).filter((d) => d.startsWith('asd-'))
const texts: [string, string][] = [['the scan rules', SCAN_RULES], ...families.map((f): [string, string] => [f, readFileSync(path.join(skillsDir, f, 'SKILL.md'), 'utf8')])]

// The accuracy run that passed told the model what to do when a feature is simply not there. Without
// that, a scan of a small application answers "undetermined" for most rules: it searches, finds nothing, and stops.
describe.each(texts)('guidance in %s', (_name, text) => {
  it('does not offer undetermined as the answer for finding nothing', () => {
    expect(text).not.toMatch(/cannot find evidence either way/)
    expect(text).not.toMatch(/ran out of places to look/)
  })

  it('says a feature the application does not have makes the rules about it not applicable', () => {
    expect(text).toMatch(/does not have[^.]*not_applicable|not_applicable[^.]*does not have/s)
  })

  it('says a missing control the application must have is open, not undetermined', () => {
    expect(text).toMatch(/must have[^.]*open/s)
  })

  it('keeps undetermined for what a repository cannot show', () => {
    expect(text).toMatch(/undetermined[^.]*(only|outside the repository|does not hold)/s)
  })
})

// A rule about what a log record holds covers every log the application writes. The pipeline's first real
// accuracy run passed a rule on timestamps by reading only the audit logger and missing a bare console.error.
describe('audit logging guidance', () => {
  const text = readFileSync(path.join(skillsDir, 'asd-audit-logging', 'SKILL.md'), 'utf8')
  it('sends the search to console and standard-error output as well as to loggers', () => {
    expect(text).toMatch(/`console\.`/)
    expect(text).toMatch(/error handler/i)
  })
  it('says rules on the content of log records cover every place the application logs', () => {
    expect(text).toMatch(/every place the application writes a log/)
  })
})

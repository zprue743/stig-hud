import { expect, test } from 'vitest'
import { explainRegression, isDependencyOrConfigFile, prNumberOf, type CommitInfo, type RegressionInput } from '../src/regression'
import { FACTS, type Fact, type FactValue } from '../src/types'

const facts = (over: Partial<Record<Fact, FactValue>> = {}) => ({ ...Object.fromEntries(FACTS.map((f) => [f, 'unknown'])), ...over }) as Record<Fact, FactValue>
const commit = (sha: string, files: string[], message = 'Change'): CommitInfo => ({ sha, author: 'R. Alvarez', date: '2026-12-01T10:00:00Z', message, prNumber: prNumberOf(message), files })
const input = (over: Partial<RegressionInput> = {}): RegressionInput => ({
  fromCommit: 'aaa', toCommit: 'bbb', changedFiles: [], commits: [], priorEvidencePaths: ['src/session.ts'], newCitationPaths: ['src/server.ts'],
  ruleHashFrom: 'h1', ruleHashTo: 'h1', dependsOnFacts: [], profileFrom: facts(), profileTo: facts(), modelFrom: 'm1', modelTo: 'm1', packHashFrom: 'p1', packHashTo: 'p1', ...over,
})

test('a changed file the earlier evidence cited is a code change, with only the commits that touched it', () => {
  const r = explainRegression(input({ changedFiles: ['src/session.ts', 'docs/notes.md'], commits: [commit('c1', ['src/session.ts']), commit('c2', ['docs/notes.md'])] }))
  expect(r.causes).toEqual(['code_changed'])
  expect(r.relevantFiles).toEqual(['src/session.ts'])
  expect(r.commits.map((c) => c.sha)).toEqual(['c1'])
  expect(r).toMatchObject({ fromCommit: 'aaa', toCommit: 'bbb', modelChanged: false, packChanged: false, changedFacts: [] })
})

test('a changed file only the new finding cites is also a code change', () => {
  expect(explainRegression(input({ changedFiles: ['src/server.ts'], commits: [commit('c1', ['src/server.ts'])] })).causes).toEqual(['code_changed'])
})

test.each(['package-lock.json', 'pnpm-lock.yaml', 'services/api/pom.xml', 'Dockerfile', 'infra/main.tf'])('when the only relevant change is %s it is a dependency or configuration change', (file) => {
  const r = explainRegression(input({ changedFiles: [file, 'README.md'], commits: [commit('c1', [file]), commit('c2', ['README.md'])] }))
  expect(r.causes).toEqual(['dependency_or_config_changed'])
  expect(r.relevantFiles).toEqual([file])
  expect(r.commits.map((c) => c.sha)).toEqual(['c1'])
})

test('a rule whose text changed adds the STIG as a cause', () => {
  expect(explainRegression(input({ ruleHashTo: 'h2' })).causes).toEqual(['stig_changed'])
})

test('a changed profile fact counts only when the rule depends on it', () => {
  const from = facts({ saml: 'no', web_ui: 'yes' })
  const to = facts({ saml: 'yes', web_ui: 'no' })
  const r = explainRegression(input({ dependsOnFacts: ['saml'], profileFrom: from, profileTo: to }))
  expect(r.causes).toEqual(['profile_changed'])
  expect(r.changedFacts).toEqual(['saml'])
  expect(explainRegression(input({ dependsOnFacts: ['pii'], profileFrom: from, profileTo: to })).causes).toEqual(['nothing_relevant_changed'])
})

test('when nothing relevant changed it says so, and whether the model or the rule pack differ', () => {
  const r = explainRegression(input({ changedFiles: ['docs/notes.md'], commits: [commit('c1', ['docs/notes.md'])], modelTo: 'm2', packHashTo: 'p2' }))
  expect(r.causes).toEqual(['nothing_relevant_changed'])
  expect(r).toMatchObject({ modelChanged: true, packChanged: true, commits: [], relevantFiles: [] })
})

test('code and the STIG changing together give both causes, code first', () => {
  const r = explainRegression(input({ changedFiles: ['src/session.ts'], commits: [commit('c1', ['src/session.ts'])], ruleHashTo: 'h2' }))
  expect(r.causes).toEqual(['code_changed', 'stig_changed'])
})

test('code and a lockfile changing together give both causes, code first', () => {
  const r = explainRegression(input({ changedFiles: ['src/session.ts', 'package-lock.json'], commits: [commit('c1', ['src/session.ts']), commit('c2', ['package-lock.json'])] }))
  expect(r.causes).toEqual(['code_changed', 'dependency_or_config_changed'])
  expect(r.commits.map((c) => c.sha)).toEqual(['c1', 'c2'])
})

test('knows dependency manifests, lockfiles and deployment files from source files', () => {
  for (const p of ['package.json', 'api/go.sum', 'requirements.txt', 'Cargo.lock', 'docker-compose.yml', 'deploy/values.yaml', 'k8s/deployment.yaml', 'Dockerfile.prod', 'app.csproj']) expect(isDependencyOrConfigFile(p), p).toBe(true)
  for (const p of ['src/server.ts', 'docs/package.json.md', 'src/config.ts', 'README.md']) expect(isDependencyOrConfigFile(p), p).toBe(false)
})

test('reads the pull request number from a merge or squash commit message', () => {
  expect(prNumberOf('Merge pull request #212 from acme/fix-session')).toBe(212)
  expect(prNumberOf('Tighten the session cookie (#87)\n\nDetails')).toBe(87)
  expect(prNumberOf("Merge branch 'fix' into 'main'\n\nSee merge request platform/api!45")).toBe(45)
  expect(prNumberOf('Fix issue #12 in the parser, more to do')).toBeNull()
})

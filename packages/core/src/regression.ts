import type { Fact, FactValue } from './types'

/** Why a rule that was Not a finding is now proposed Open (spec section 8.1), most specific first. */
export type RegressionCause = 'code_changed' | 'dependency_or_config_changed' | 'stig_changed' | 'profile_changed' | 'nothing_relevant_changed'
export interface CommitInfo { sha: string; author: string; date: string; message: string; prNumber: number | null; files: string[] }
export interface RegressionInput {
  /** The commit the earlier answer was made against, and the commit just scanned. */
  fromCommit: string; toCommit: string
  changedFiles: string[]; commits: CommitInfo[]
  priorEvidencePaths: string[]; newCitationPaths: string[]
  ruleHashFrom: string; ruleHashTo: string
  dependsOnFacts: Fact[]; profileFrom: Record<Fact, FactValue>; profileTo: Record<Fact, FactValue>
  modelFrom: string; modelTo: string; packHashFrom: string; packHashTo: string
}
export interface Regression {
  causes: RegressionCause[]
  /** The commits that touched a relevant file. */
  commits: CommitInfo[]
  relevantFiles: string[]
  changedFacts: Fact[]
  modelChanged: boolean
  packChanged: boolean
  fromCommit: string
  toCommit: string
}

const NAMES = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'gradle.lockfile', 'gradle.properties',
  'pipfile', 'pipfile.lock', 'poetry.lock', 'pyproject.toml', 'setup.py', 'setup.cfg', 'uv.lock',
  'go.mod', 'go.sum', 'cargo.toml', 'cargo.lock', 'gemfile', 'gemfile.lock', 'composer.json', 'composer.lock', 'packages.lock.json', 'nuget.config', 'directory.packages.props',
  'chart.yaml', 'chart.lock', 'kustomization.yaml', 'kustomization.yml', 'zarf.yaml', 'uds-bundle.yaml',
])
const PATTERNS = [
  /^requirements[\w.-]*\.txt$/, /^dockerfile([.-][\w.-]+)?$/, /^[\w.-]+\.dockerfile$/, /^(docker-)?compose[\w.-]*\.ya?ml$/, /\.(tf|tfvars|hcl)$/,
  /\.(csproj|fsproj|vbproj|sln)$/, /^values[\w.-]*\.ya?ml$/,
]
const DEPLOY_DIR = /(^|\/)(k8s|kubernetes|helm|charts?|deploy|deployment|manifests|terraform|infra|infrastructure)\//

/** True for lockfiles, dependency manifests and deployment files: changes the team may not have written by hand. */
export function isDependencyOrConfigFile(path: string): boolean {
  const lower = path.toLowerCase()
  const name = lower.split('/').pop() ?? ''
  if (NAMES.has(name) || PATTERNS.some((p) => p.test(name))) return true
  return DEPLOY_DIR.test(lower) && /\.(ya?ml|json|tpl)$/.test(name)
}

/** The pull or merge request a commit came from, when its message says so in the way the code hosts write it. */
export function prNumberOf(message: string): number | null {
  const first = message.split('\n')[0] ?? ''
  const m = /^Merge pull request #(\d+)\b/.exec(first) ?? /\(#(\d+)\)\s*$/.exec(first) ?? /^See merge request \S*!(\d+)\s*$/m.exec(message)
  return m ? Number(m[1]) : null
}

/**
 * Sorts out why an answer turned from Not a finding to Open, from facts only: what changed in git
 * between the two commits, whether the rule's text changed, and whether the system profile changed.
 */
export function explainRegression(input: RegressionInput): Regression {
  const cited = new Set([...input.priorEvidencePaths, ...input.newCitationPaths])
  const changedCited = input.changedFiles.filter((f) => cited.has(f))
  const code = changedCited.filter((f) => !isDependencyOrConfigFile(f))
  const dependencies = input.changedFiles.filter(isDependencyOrConfigFile)
  const changedFacts = input.dependsOnFacts.filter((f) => input.profileFrom[f] !== input.profileTo[f])

  const causes: RegressionCause[] = []
  if (code.length) causes.push('code_changed')
  if (dependencies.length) causes.push('dependency_or_config_changed')
  if (input.ruleHashFrom !== input.ruleHashTo) causes.push('stig_changed')
  if (changedFacts.length) causes.push('profile_changed')
  if (causes.length === 0) causes.push('nothing_relevant_changed')

  const relevant = [...new Set([...code, ...dependencies])]
  const isRelevant = new Set(relevant)
  return {
    causes, relevantFiles: relevant, commits: input.commits.filter((c) => c.files.some((f) => isRelevant.has(f))), changedFacts,
    modelChanged: input.modelFrom !== input.modelTo, packChanged: input.packHashFrom !== input.packHashTo,
    fromCommit: input.fromCommit, toCommit: input.toCommit,
  }
}

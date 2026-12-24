import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { expect, test } from 'vitest'
import { parseXccdf } from '../../packages/core/src/index'
import { miniXccdf, nextReleaseXccdf } from '../../apps/web/test/helpers/seed'
import { releaseSummary } from '../../scripts/catalog-summary'

const dir = path.join(import.meta.dirname, '..', '..', '.github', 'workflows')
const load = (name: string) => parse(readFileSync(path.join(dir, name), 'utf8')) as { on: Record<string, unknown> & { schedule?: unknown }; permissions: unknown; jobs: Record<string, unknown> }

test('there are only the two workflows, to keep Actions minutes low', () => {
  expect(readdirSync(dir).sort()).toEqual(['catalog-sync.yml', 'ci.yml'])
})

test('the catalog sync runs weekly or by hand, and may only write contents and pull requests', () => {
  const w = load('catalog-sync.yml')
  expect(Object.keys(w.on).sort()).toEqual(['schedule', 'workflow_dispatch'])
  expect(w.on.schedule).toEqual([{ cron: '0 6 * * 1' }])
  expect(w.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' })
  const job = Object.values(w.jobs)[0] as { 'timeout-minutes': number; steps: { run?: string; uses?: string; if?: string }[] }
  expect(job['timeout-minutes']).toBeLessThanOrEqual(10)
  const runs = job.steps.map((s) => s.run ?? '').join('\n')
  expect(runs).toContain('scripts/catalog-sync.ts')
  expect(runs).toContain('git status --porcelain packs/asd/catalog')
  expect(runs).toContain('gh pr create')
  // Everything after the probe is skipped when no new release was written.
  const after = job.steps.slice(job.steps.findIndex((s) => (s.run ?? '').includes('git status --porcelain')) + 1)
  expect(after.length).toBeGreaterThan(0)
  for (const s of after) expect(s.if).toContain("steps.probe.outputs.found == 'true'")
  // Only the actions CI already uses.
  expect(job.steps.filter((s) => s.uses).map((s) => s.uses!.split('@')[0]).sort()).toEqual(['actions/checkout', 'actions/setup-node', 'pnpm/action-setup'])
})

test('the pull request body counts the added, changed and removed rules', () => {
  const prev = parseXccdf(miniXccdf)
  const next = parseXccdf(nextReleaseXccdf())
  const text = releaseSummary(prev, next)
  expect(text).toContain(`V${prev.version}R${prev.release}`)
  expect(text).toContain(`V${next.version}R${next.release}`)
  expect(text).toMatch(/1 rule added/)
  expect(text).toMatch(/1 rule changed/)
  expect(text).toMatch(/1 rule removed/)
  expect(text).toContain('V-299999')
})

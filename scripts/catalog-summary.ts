import { diffBenchmarks, type ParsedBenchmark } from '../packages/core/src/index'

const count = (n: number, what: string) => `${n} ${n === 1 ? 'rule' : 'rules'} ${what}`

/** What a new release changes, in Markdown, for the pull request that adds it to the bundled catalog. */
export function releaseSummary(prev: ParsedBenchmark, next: ParsedBenchmark): string {
  const d = diffBenchmarks(prev.rules, next.rules)
  const list = (title: string, ids: string[]) => (ids.length ? [``, `**${title}**`, ``, ...ids.slice(0, 60).map((id) => `- ${id}`), ...(ids.length > 60 ? [`- and ${ids.length - 60} more`] : [])] : [])
  return [
    `Adds V${next.version}R${next.release}${next.releaseDate ? ` (released ${next.releaseDate})` : ''} to the bundled catalog. The newest bundled release was V${prev.version}R${prev.release}.`,
    ``,
    `${count(d.added.length, 'added')}, ${count(d.changed.length, 'changed')}, ${count(d.removed.length, 'removed')}, ${d.unchanged.length} unchanged${d.renumbered.length ? `, ${d.renumbered.length} renumbered` : ''}.`,
    ...list('Added', d.added.map((r) => `${r.groupId} ${r.title}`)),
    ...list('Changed', d.changed.map((c) => `${c.to.groupId} (${c.fields.join(', ')})`)),
    ...list('Removed', d.removed.map((r) => `${r.groupId} ${r.title}`)),
    ``,
    `Before merging: a new rule has no entry in \`packs/asd/overlay.yaml\` until one is written, and is assessed with the general method until then. The pack test output in this run shows which rules are missing.`,
  ].join('\n')
}

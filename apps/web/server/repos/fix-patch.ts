import type { FixChange } from '@astra/ai'
import { structuredPatch } from 'diff'

/**
 * A drafted fix as one patch in git's format, for `git apply` in a checkout of the commit it was drafted on.
 * New and deleted files are marked as such, so applying it creates and removes them.
 */
export function patchOf(changes: FixChange[], context = 3): string {
  let out = ''
  for (const c of changes) {
    const p = structuredPatch(c.path, c.path, c.before ?? '', c.after ?? '', '', '', { context })
    if (p.hunks.length === 0) continue
    out += `diff --git a/${c.path} b/${c.path}\n`
    if (c.before === null) out += 'new file mode 100644\n'
    if (c.after === null) out += 'deleted file mode 100644\n'
    out += `--- ${c.before === null ? '/dev/null' : `a/${c.path}`}\n+++ ${c.after === null ? '/dev/null' : `b/${c.path}`}\n`
    for (const h of p.hunks) out += `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join('\n')}\n`
  }
  return out
}

<script setup lang="ts">
import type { FileDiff } from '~/utils/fixes'

/** One file of a drafted fix: the lines that change, with the lines around each place. */
defineProps<{ file: FileDiff }>()
const KIND = { new: 'New file', deleted: 'Deleted', changed: '' } as const
const CHANGE = { '+': 'add', '-': 'del', ' ': 'same' } as const
</script>

<template>
  <figure class="diff-file">
    <figcaption><span class="mono path">{{ file.path }}</span><span v-if="KIND[file.kind]" class="tag">{{ KIND[file.kind] }}</span></figcaption>
    <p v-if="file.hunks.length === 0" class="muted empty">No text change.</p>
    <pre v-else class="diff" tabindex="0" :aria-label="`Changes to ${file.path}`"><template v-for="(h, i) in file.hunks" :key="i"><span v-if="i > 0 || h.at > 1" class="gap">Line {{ h.at }}
</span><span v-for="(l, j) in h.lines" :key="`${i}-${j}`" :data-change="CHANGE[l.sign]"><span class="sign">{{ l.sign }}</span> {{ l.text }}
</span></template></pre>
  </figure>
</template>

<style scoped>
.diff-file { margin: 0; min-width: 0; }
.diff-file + .diff-file { margin-top: 18px; }
figcaption { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; margin-bottom: 6px; }
.path { overflow-wrap: anywhere; }
.empty { margin: 0; }
.diff { margin: 0; padding: 10px 0; background: var(--astra-rail); border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); overflow-x: auto; max-height: 70vh; font-size: 13px; line-height: 1.5; user-select: text; }
.diff > span { display: block; padding: 0 12px; min-width: max-content; }
.gap { color: var(--astra-muted); border-block: 1px dashed var(--astra-line); margin-block: 4px; user-select: none; }
.sign { user-select: none; }
[data-change='add'] { background: var(--astra-diff-add-bg); color: var(--astra-diff-add-text); }
[data-change='del'] { background: var(--astra-diff-del-bg); color: var(--astra-diff-del-text); }
</style>

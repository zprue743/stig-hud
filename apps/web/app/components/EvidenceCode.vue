<script setup lang="ts">
/**
 * Code a scan cited, shown with the file's own line numbers. When the code carries lines around the
 * quote, `quoted` says which ones the quote covers; without it every line shown is the quote.
 */
import { computed } from 'vue'

const props = defineProps<{ path: string; startLine: number; code: string; commitSha?: string | null; quoted?: { start: number; end: number } }>()

const lines = computed(() => props.code.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map((text, i) => {
  const n = props.startLine + i
  return { n, text, quoted: props.quoted ? n >= props.quoted.start && n <= props.quoted.end : true }
}))
const where = computed(() => {
  const last = lines.value.at(-1)!.n
  return last === props.startLine ? `${props.path}, line ${props.startLine}` : `${props.path}, lines ${props.startLine} to ${last}`
})
</script>

<template>
  <figure class="evidence-code">
    <figcaption>
      <span class="where mono">{{ where }}</span>
      <span v-if="commitSha" class="commit muted mono">at {{ commitSha.slice(0, 7) }}</span>
    </figcaption>
    <!-- tabindex lets a keyboard user scroll long lines sideways. -->
    <div class="code" tabindex="0" role="group" :aria-label="`Code from ${where}`">
      <div v-for="l in lines" :key="l.n" class="line" :data-line="l.n" :data-quoted="l.quoted || undefined">
        <span class="num" aria-hidden="true">{{ l.n }}</span><span v-if="l.quoted && quoted" class="visually-hidden">Quoted line</span><span class="src">{{ l.text }}</span>
      </div>
    </div>
  </figure>
</template>

<style scoped>
.evidence-code { margin: 0; border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); overflow: hidden; }
figcaption { display: flex; flex-wrap: wrap; gap: 4px 12px; justify-content: space-between; padding: 6px 10px; border-bottom: 1px solid var(--astra-line); font-size: 12px; overflow-wrap: anywhere; }
.code { overflow-x: auto; font-family: var(--astra-mono); font-size: 12.5px; line-height: 1.55; padding: 4px 0; background: var(--astra-ground); }
.line { display: flex; width: max-content; min-width: 100%; border-left: 3px solid transparent; }
.line[data-quoted] { border-left-color: var(--astra-accent); background: var(--astra-notice-bg); }
.num { flex: none; width: 5ch; padding-right: 10px; text-align: right; color: var(--astra-muted); user-select: none; font-variant-numeric: tabular-nums; }
.src { white-space: pre; padding-right: 12px; }
</style>

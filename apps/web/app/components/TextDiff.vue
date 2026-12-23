<script setup lang="ts">
import { diffLines } from 'diff'
import { computed } from 'vue'

const props = defineProps<{ from: string; to: string }>()

const lines = computed(() => {
  const out: { change: 'add' | 'del' | 'same'; text: string }[] = []
  for (const part of diffLines(props.from.trimEnd() + '\n', props.to.trimEnd() + '\n')) {
    const change = part.added ? 'add' : part.removed ? 'del' : 'same'
    for (const text of part.value.replace(/\n$/, '').split('\n')) out.push({ change, text })
  }
  return out
})
const changed = computed(() => lines.value.some((l) => l.change !== 'same'))
const sign = { add: '+', del: '-', same: ' ' } as const
</script>

<template>
  <p v-if="!changed" class="muted">No change.</p>
  <pre v-else class="text-diff" tabindex="0"><span v-for="(l, i) in lines" :key="i" :data-change="l.change"><span class="sign">{{ sign[l.change] }}</span> {{ l.text }}
</span></pre>
</template>

<style scoped>
.text-diff { margin: 0; padding: 12px; background: var(--astra-rail); border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); white-space: pre-wrap; overflow-wrap: anywhere; max-height: 420px; overflow: auto; }
.text-diff > span { display: block; padding: 0 6px; }
.sign { user-select: none; }
[data-change='add'] { background: var(--astra-diff-add-bg); color: var(--astra-diff-add-text); }
[data-change='del'] { background: var(--astra-diff-del-bg); color: var(--astra-diff-del-text); }
</style>

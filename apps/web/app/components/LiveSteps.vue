<script setup lang="ts">
import type { StepState } from '../utils/running'

/** The steps of a longer piece of work side by side, with the one under way moving. */
defineProps<{ steps: { label: string; state: StepState }[]; label: string }>()
const SAID: Record<StepState, string> = { done: 'done', current: 'in progress', stopped: 'stopped here', pending: 'not started' }
</script>

<template>
  <ol class="steps" :aria-label="label" :style="{ '--n': steps.length }">
    <li v-for="(s, i) in steps" :key="s.label" :data-state="s.state" :aria-current="s.state === 'current' ? 'step' : undefined">
      <span class="bar" aria-hidden="true" />
      <span>{{ i + 1 }}. {{ s.label }}</span>
      <span class="visually-hidden">{{ SAID[s.state] }}</span>
    </li>
  </ol>
</template>

<style scoped>
.steps { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); gap: 14px; }
li { display: grid; gap: 8px; color: var(--astra-muted); }
.bar { position: relative; overflow: hidden; height: 5px; border-radius: 3px; background: var(--astra-line-strong); }
[data-state='done'], [data-state='current'] { color: var(--astra-text); }
[data-state='done'] .bar { background: var(--astra-naf); }
[data-state='current'] { font-weight: 600; }
[data-state='current'] .bar::after { content: ''; position: absolute; inset-block: 0; left: 0; width: 40%; border-radius: inherit; background: var(--astra-accent); animation: astra-sweep 1.6s ease-in-out infinite; }
[data-state='stopped'] .bar { background: repeating-linear-gradient(90deg, var(--astra-open) 0 6px, transparent 6px 10px); }
@media (max-width: 760px) { .steps { grid-template-columns: minmax(0, 1fr); gap: 8px; } li { grid-template-columns: 40px minmax(0, 1fr); align-items: center; } }
@media (prefers-reduced-motion: reduce) { [data-state='current'] .bar::after { width: 100%; animation: astra-breathe 3s ease-in-out infinite; } }
</style>

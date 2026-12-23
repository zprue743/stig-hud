<script setup lang="ts">
import type { ThemeMode } from '../utils/theme-mode'

const { mode, set } = useThemeMode()
const options: { value: ThemeMode; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
]
</script>

<template>
  <GhostSegmentedControl class="theme-toggle" aria-label="Theme" :model-value="mode" @update:model-value="(v) => set(v as ThemeMode)">
    <GhostSegmentedControlItem v-for="o in options" :key="o.value" :value="o.value" class="seg">{{ o.label }}</GhostSegmentedControlItem>
  </GhostSegmentedControl>
</template>

<style scoped>
.theme-toggle { display: inline-flex; gap: 4px; }
.seg { height: var(--astra-control-h-sm); padding: 0 10px; border: 1px solid var(--astra-line-strong); border-radius: var(--astra-radius-control); background: transparent; color: var(--astra-text); font: inherit; cursor: pointer; }
.seg[aria-pressed='true'] { background: var(--astra-hover); font-weight: 600; }
</style>

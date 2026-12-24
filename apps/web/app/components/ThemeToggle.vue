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
    <GhostSegmentedControlItem v-for="o in options" :key="o.value" :value="o.value" class="seg" :aria-label="o.label" :title="o.label">
      <AppIcon :name="o.value" :size="15" />
    </GhostSegmentedControlItem>
  </GhostSegmentedControl>
</template>

<style scoped>
.theme-toggle { display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--astra-line-strong); border-radius: var(--astra-radius-pill); }
.seg { display: grid; place-items: center; width: 30px; height: 26px; border: 0; border-radius: var(--astra-radius-pill); background: transparent; color: var(--astra-muted); cursor: pointer; }
.seg:hover { color: var(--astra-text); }
.seg[aria-pressed='true'] { background: var(--astra-accent); color: var(--astra-on-accent); }
@media (pointer: coarse) { .seg { width: 44px; height: 44px; } }
</style>

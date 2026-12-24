<script setup lang="ts">
// The themed select parts carry the class names the select recipe styles. See app.vue for the recipe import.
import { GhostSelect, GhostSelectContent, GhostSelectGroup, GhostSelectLabel, GhostSelectOption, GhostSelectTrigger, GhostSelectValue } from '@ghostvue/themes/components'

export interface SelectOption { value: string; label: string; group?: string }
const props = defineProps<{ options: SelectOption[]; label: string; placeholder?: string; disabled?: boolean; size?: 'sm' | 'md' }>()
const model = defineModel<string>({ default: '' })

const groups = computed(() => {
  const out = new Map<string, SelectOption[]>()
  for (const o of props.options) out.set(o.group ?? '', [...(out.get(o.group ?? '') ?? []), o])
  return [...out.entries()]
})
</script>

<template>
  <!-- The key makes the select start over when the value is cleared: without a value it keeps showing the last one it had. -->
  <GhostSelect :key="model === '' ? 'empty' : 'set'" :model-value="model === '' ? undefined : model" :placeholder="placeholder ?? 'Choose'" :disabled="disabled" @update:model-value="(v) => (model = typeof v === 'string' ? v : '')">
    <GhostSelectTrigger :aria-label="label" :size="size ?? 'md'" class="app-select">
      <GhostSelectValue />
      <span class="chev" aria-hidden="true" />
    </GhostSelectTrigger>
    <GhostSelectContent class="app-select-list">
      <template v-for="[group, opts] in groups" :key="group">
        <GhostSelectGroup v-if="group">
          <GhostSelectLabel>{{ group }}</GhostSelectLabel>
          <GhostSelectOption v-for="o in opts" :key="o.value" :value="o.value">{{ o.label }}</GhostSelectOption>
        </GhostSelectGroup>
        <template v-else>
          <GhostSelectOption v-for="o in opts" :key="o.value" :value="o.value">{{ o.label }}</GhostSelectOption>
        </template>
      </template>
    </GhostSelectContent>
  </GhostSelect>
</template>

<style scoped>
.app-select { min-width: 150px; max-width: 100%; background: var(--astra-well); border-color: var(--astra-line-strong); border-radius: var(--astra-radius-control); cursor: pointer; }
.app-select:hover { background: var(--astra-hover); }
/* A drawn chevron with room on its right, so it never hugs the edge. */
.chev { width: 7px; height: 7px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: translateY(-2px) rotate(45deg); margin: 0 4px 0 10px; flex: none; opacity: 0.75; }
</style>

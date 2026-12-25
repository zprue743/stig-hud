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

// Like a native select, the button is as wide as its longest option, so the menu can match it.
const longest = computed(() => props.options.reduce((a, o) => (o.label.length > a.length ? o.label : a), props.placeholder ?? 'Choose'))
</script>

<template>
  <GhostSelect :model-value="model === '' ? undefined : model" :placeholder="placeholder ?? 'Choose'" :disabled="disabled" @update:model-value="(v) => (model = typeof v === 'string' ? v : '')">
    <GhostSelectTrigger :aria-label="label" :size="size ?? 'md'" class="app-select">
      <GhostSelectValue class="value" :data-longest="longest" />
    </GhostSelectTrigger>
    <GhostSelectContent class="app-select-list" :offset="4">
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
.app-select { min-width: 150px; max-width: min(320px, 100%); background: var(--astra-well); border-color: var(--astra-line-strong); border-radius: var(--astra-radius-control); cursor: pointer; }
.app-select:hover { background: var(--astra-hover); }
/* Takes the room of the longest option without showing it. */
.value::after { content: attr(data-longest); display: block; height: 0; overflow: hidden; visibility: hidden; }
/* GhostVue keeps the menu inside the window and at least as wide as its button; these keep it off the edge and stop a long list or label from taking over. */
.app-select-list { max-inline-size: min(max(var(--ghost-select-trigger-width, 0px), 320px), calc(100vw - 16px)); max-block-size: min(360px, calc(var(--ghost-select-available-height, 100dvh) - 8px)); overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--astra-line-strong) transparent; }
/* The group being scrolled through stays named. */
.app-select-list :deep([data-part='label']) { position: sticky; top: calc(-1 * var(--ghost-space-inset-2xs)); z-index: 1; background: var(--ghost-elevation-3-bg); font-weight: 600; }
</style>

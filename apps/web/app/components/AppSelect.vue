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
const trigger = useTemplateRef<{ element: HTMLElement | null }>('trigger')
const width = ref(0)
const menu = useTemplateRef<{ element: HTMLElement | null }>('menu')
async function opened(open: boolean) {
  if (!open) return
  width.value = trigger.value?.element?.getBoundingClientRect().width ?? 0
  await nextTick()
  // The select focuses the chosen option without scrolling to it, so a long list would open with it out of sight.
  const list = menu.value?.element
  const chosen = list?.querySelector('[aria-selected="true"]')
  if (!list || !chosen) return
  const l = list.getBoundingClientRect()
  const c = chosen.getBoundingClientRect()
  list.scrollTop += c.top + c.height / 2 - (l.top + l.height / 2)
}
</script>

<template>
  <!-- The key makes the select start over when the value is cleared: without a value it keeps showing the last one it had. -->
  <GhostSelect :key="model === '' ? 'empty' : 'set'" :model-value="model === '' ? undefined : model" :placeholder="placeholder ?? 'Choose'" :disabled="disabled" @update:model-value="(v) => (model = typeof v === 'string' ? v : '')" @update:open="opened">
    <GhostSelectTrigger ref="trigger" :aria-label="label" :size="size ?? 'md'" class="app-select">
      <GhostSelectValue class="value" :data-longest="longest" />
      <span class="chev" aria-hidden="true" />
    </GhostSelectTrigger>
    <GhostSelectContent ref="menu" class="app-select-list" placement="bottom-start" :offset="4" :style="{ '--app-select-width': `${width}px` }">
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
/* Half the window less the button always fits above or below it, so the menu is never cut off. */
.app-select-list { min-inline-size: var(--app-select-width); max-inline-size: min(max(var(--app-select-width), 320px), calc(100vw - 16px)); max-block-size: min(360px, calc(50dvh - 40px)); overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--astra-line-strong) transparent; }
/* The group being scrolled through stays named. */
.app-select-list :deep([data-part='label']) { position: sticky; top: calc(-1 * var(--ghost-space-inset-2xs)); z-index: 1; background: var(--ghost-elevation-3-bg); font-weight: 600; }
/* A drawn chevron with room on its right, so it never hugs the edge. */
.chev { width: 7px; height: 7px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: translateY(-2px) rotate(45deg); margin: 0 4px 0 10px; flex: none; opacity: 0.75; }
</style>

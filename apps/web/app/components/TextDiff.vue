<script setup lang="ts">
import { GhostDiff } from '@ghostvue/themes/components'

/** Two versions of a rule's text, shown whole with the changed lines marked. */
defineProps<{ from: string; to: string }>()
</script>

<template>
  <GhostDiff class="text-diff" :before="from.trimEnd()" :after="to.trimEnd()" :context-lines="Infinity" wrap :messages="{ noChanges: 'No change.' }" />
</template>

<style scoped>
.text-diff { max-height: 420px; overflow: auto; background: var(--astra-rail); border-radius: var(--astra-radius-panel); }
.text-diff :deep([data-change='added']) { background: var(--astra-diff-add-bg); color: var(--astra-diff-add-text); }
.text-diff :deep([data-change='removed']) { background: var(--astra-diff-del-bg); color: var(--astra-diff-del-text); }
</style>

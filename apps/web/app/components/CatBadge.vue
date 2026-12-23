<script setup lang="ts">
import type { Severity } from '@astra/core'
import { GhostBadge } from '@ghostvue/vue'
import { CAT_LABEL } from '../utils/labels'

defineProps<{ severity: Severity }>()
</script>

<template>
  <GhostBadge class="cat-badge" :data-severity="severity">{{ CAT_LABEL[severity] }}</GhostBadge>
</template>

<style scoped>
/* Category is shown by form, not hue: filled, outlined, dashed. */
.cat-badge { display: inline-flex; align-items: center; height: 22px; padding: 0 7px; border-radius: var(--astra-radius-control); border: 1.5px solid var(--astra-text); font-size: 12px; font-weight: 650; white-space: nowrap; }
[data-severity='high'] { background: var(--astra-text); color: var(--astra-ground); }
[data-severity='low'] { border-style: dashed; }
</style>

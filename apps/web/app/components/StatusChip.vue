<script setup lang="ts">
import type { Status } from '@astra/core'
import { GhostBadge } from '@ghostvue/vue'
import { STATUS_LABEL } from '../utils/labels'

defineProps<{ status: Status }>()
</script>

<template>
  <GhostBadge class="status-chip" :data-status="status">
    <span class="mark" aria-hidden="true" />{{ STATUS_LABEL[status] }}
  </GhostBadge>
</template>

<style scoped>
.status-chip { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; font-weight: 500; }
.mark { width: 10px; height: 10px; flex: none; border: 1.5px solid var(--astra-nr); }
/* Shape differs as well as color, so status never depends on color alone. */
[data-status='open'] { color: var(--astra-open-text); }
[data-status='open'] .mark { background: var(--astra-open); border-color: var(--astra-open); border-radius: 2px; }
[data-status='not_a_finding'] { color: var(--astra-naf-text); }
[data-status='not_a_finding'] .mark { background: var(--astra-naf); border-color: var(--astra-naf); border-radius: 50%; }
[data-status='not_applicable'] { color: var(--astra-muted); }
[data-status='not_applicable'] .mark { background: var(--astra-na); border-color: var(--astra-na); height: 4px; }
[data-status='not_reviewed'] { color: var(--astra-muted); }
[data-status='not_reviewed'] .mark { background: transparent; border-radius: 2px; }
</style>

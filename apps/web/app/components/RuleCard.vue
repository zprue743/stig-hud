<script setup lang="ts">
import CatBadge from './CatBadge.vue'
import type { StripItem } from './RuleStrip.vue'
import StatusChip from './StatusChip.vue'

/** What the strip says about one rule, in the hover card and in the panel a tap opens. */
defineProps<{ item: StripItem }>()
</script>

<template>
  <p class="card-head">
    <span class="mono">{{ item.groupId }}</span>
    <CatBadge :severity="item.severity" />
    <StatusChip :status="item.status" />
  </p>
  <p v-if="item.title" class="card-title">{{ item.title }}</p>
  <p v-if="item.stateLine" class="muted">{{ item.stateLine }}</p>
</template>

<script setup lang="ts">
import type { Marking } from '@astra/core'

// The banner's colors are set by policy and passed in as data; they are not theme tokens.
defineProps<{ marking: Marking; place: 'top' | 'bottom' }>()
</script>

<template>
  <div
    v-if="marking.position !== 'off' && (place === 'top' || marking.position === 'top-bottom')"
    class="marking"
    role="note"
    aria-label="Classification marking"
    :style="{ background: marking.background, color: marking.foreground }"
  >
    {{ marking.text }}
  </div>
</template>

<style scoped>
.marking { text-align: center; font-weight: 650; font-size: 12px; line-height: 22px; min-height: 22px; padding: 0 8px; letter-spacing: 0.02em; }
</style>

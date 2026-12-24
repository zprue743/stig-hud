<script setup lang="ts">
import { LETTER, STAR, TILE } from '../utils/mark'

/** The ASTRA mark in the theme's accent color, with the letter cut through to what is behind it. Decorative: the name is always written beside it. */
defineProps<{ size: number }>()
</script>

<template>
  <svg class="astra-mark" :width="size" :height="size" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <path fill-rule="evenodd" :d="TILE + LETTER + STAR" />
  </svg>
</template>

<style scoped>
.astra-mark { flex: none; fill: var(--astra-accent); }
</style>

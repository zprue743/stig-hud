<script setup lang="ts">
import { resolveMarking } from '@astra/core'

useThemeMode()
const { data: boot } = await useFetch('/api/bootstrap')
const marking = computed(() => boot.value?.marking ?? resolveMarking({}))
const nav = [{ to: '/library', label: 'STIG library' }]
</script>

<template>
  <AppShell :marking="marking" :nav="nav">
    <slot />
  </AppShell>
</template>

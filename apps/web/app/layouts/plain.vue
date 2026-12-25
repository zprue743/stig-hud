<script setup lang="ts">
import { resolveMarking } from '@astra/core/browser'

useThemeMode()
const { boot, load } = useSession()
if (!boot.value) await load()
const marking = computed(() => boot.value?.marking ?? resolveMarking({}))
</script>

<template>
  <div class="plain">
    <MarkingBanner :marking="marking" place="top" />
    <main id="main"><slot /></main>
    <MarkingBanner :marking="marking" place="bottom" />
  </div>
</template>

<style scoped>
.plain { min-height: 100dvh; display: flex; flex-direction: column; }
main { flex: 1; display: grid; place-items: center; padding: 24px 16px; }
</style>

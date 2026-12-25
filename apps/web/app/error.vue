<script setup lang="ts">
import type { NuxtError } from '#app'
import type { Marking } from '@astra/core'
import '@fontsource-variable/public-sans'
import '@fontsource-variable/unbounded'
import './theme/astra.generated.css'
import './theme/astra.css'

/** Shown in place of the whole app when a page cannot be: an address that does not exist, or a fault. */
const props = defineProps<{ error: NuxtError }>()
useThemeMode()
const missing = computed(() => props.error.statusCode === 404)
const fault = computed(() => (props.error.statusCode ?? 500) >= 500)
const title = computed(() => (missing.value ? 'Not found' : fault.value ? 'Something went wrong' : 'This page cannot be shown'))
const text = computed(() => {
  const said = props.error.statusMessage ?? ''
  if (missing.value) return said && !said.startsWith('Page not found') ? said : 'This page does not exist, or you do not have access to it.'
  // What a fault says is for the server's log, not for the reader.
  return fault.value || !said ? 'ASTRA could not show this page. Try again in a moment.' : said
})
useHead({ title: () => `${title.value} · ASTRA` })

// The marking belongs on every page. When it cannot be read, none is shown rather than a wrong one.
const { boot, load } = useSession()
if (!boot.value) await load().catch(() => {})
const marking = computed<Marking | null>(() => boot.value?.marking ?? null)
const reload = () => window.location.reload()
</script>

<template>
  <div class="failed">
    <MarkingBanner v-if="marking" :marking="marking" place="top" />
    <main id="main">
      <section class="panel card" aria-labelledby="error-h">
        <p class="brand"><AstraMark :size="28" />ASTRA</p>
        <h1 id="error-h">{{ title }}</h1>
        <p class="muted">{{ text }}</p>
        <div class="actions">
          <a class="btn" data-variant="primary" href="/">Go to the start page</a>
          <GhostButton v-if="fault" class="btn" @click="reload">Try again</GhostButton>
        </div>
      </section>
    </main>
    <MarkingBanner v-if="marking" :marking="marking" place="bottom" />
  </div>
</template>

<style scoped>
.failed { min-height: 100dvh; display: flex; flex-direction: column; }
main { flex: 1; display: grid; place-items: center; padding: 24px 16px; }
.card { width: min(460px, 100%); display: grid; gap: 14px; padding: 28px; }
.brand { display: flex; align-items: center; gap: 10px; font-weight: 700; letter-spacing: 0.02em; }
</style>

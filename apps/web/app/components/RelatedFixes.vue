<script setup lang="ts">
import { fixStateLabel, type FixSummary } from '~/utils/fixes'

/** The fixes for one rule, on that rule's page: where each stands, with links to the fix and to its request on the code host. */
defineProps<{ fixes: FixSummary[]; base: string }>()
const { when } = useWhen()
</script>

<template>
  <section class="panel" aria-labelledby="related-h">
    <h2 id="related-h">{{ fixes.length === 1 ? 'Related fix' : 'Related fixes' }}</h2>
    <ul class="fixes">
      <li v-for="f in fixes" :key="f.id">
        <div class="what">
          <NuxtLink :to="`${base}/fixes/${f.id}`">{{ f.title }}</NuxtLink>
          <p class="meta">
            <span class="fix-state" :data-state="f.state"><span class="mark" aria-hidden="true" />{{ fixStateLabel(f) }}</span>
            <span class="muted">Started {{ when(f.createdAt) }}</span>
          </p>
          <p v-if="f.state === 'merged'" class="muted hint">Scan this rule to check the merged code.</p>
        </div>
        <a v-if="f.prUrl" class="btn" data-size="sm" :href="f.prUrl" target="_blank" rel="noopener noreferrer">See the {{ f.requestName }}<span class="visually-hidden"> (opens in a new tab)</span></a>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.fixes { list-style: none; margin: 0; padding: 0; display: grid; gap: 14px; }
.fixes li { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between; }
.what { min-width: 0; overflow-wrap: anywhere; }
.meta { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; margin: 4px 0 0; }
.hint { margin: 4px 0 0; }
</style>

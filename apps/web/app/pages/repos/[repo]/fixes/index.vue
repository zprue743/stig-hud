<script setup lang="ts">
import { fixStateLabel, type FixSummary } from '~/utils/fixes'

const { repo, repoId, base, canRead, canFix } = await useRepoChecklist()
useHead({ title: () => `${repo.value.fullPath} fixes` })
if (!canRead) await navigateTo(base, { replace: true })
const { when } = useWhen()

const { data, refresh } = await useFetch<{ fixes: FixSummary[] }>('/api/fixes', { query: { repositoryId: repoId }, key: `fixes-${repoId}`, default: () => ({ fixes: [] }) })
const reload = useBatched(() => refresh())
useLive(['fix.changed'], (e) => {
  if (e.type === 'resync' || ('repositoryId' in e && e.repositoryId === repoId)) reload()
})
const requestName = computed(() => data.value.fixes[0]?.requestName ?? 'pull request')
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>Fixes</h1>
        <p class="lede">A fix is a change drafted by the model for an Open item. You read it here, and it reaches the repository only when you open it as a {{ requestName }}. ASTRA never merges and never runs your code.</p>
      </div>
    </div>

    <section class="panel" aria-labelledby="fixes-h">
      <h2 id="fixes-h">Drafted fixes</h2>
      <p v-if="data.fixes.length === 0" class="muted">
        No fixes yet.<template v-if="canFix"> Open an item with the status Open in the <NuxtLink :to="`${base}/checklist?status=open`">checklist</NuxtLink> and choose Draft a fix.</template>
      </p>
      <div v-else class="table-scroll">
        <table class="plain">
          <thead><tr><th>Fix</th><th>Rules</th><th>State</th><th class="right">Files</th><th>Started</th><th>Started by</th></tr></thead>
          <tbody>
            <tr v-for="f in data.fixes" :key="f.id">
              <td><NuxtLink :to="`${base}/fixes/${f.id}`">{{ f.title }}</NuxtLink></td>
              <td class="mono">{{ f.groupIds.join(', ') }}</td>
              <td><span class="fix-state" :data-state="f.state"><span class="mark" aria-hidden="true" />{{ fixStateLabel(f) }}</span></td>
              <td class="right">{{ f.files || '' }}</td>
              <td>{{ when(f.createdAt) }}</td>
              <td>{{ f.createdByName ?? '' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

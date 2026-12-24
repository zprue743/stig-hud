<script setup lang="ts">
import { fixStateLabel, type FixSummary } from '~/utils/fixes'
import { fixLive } from '~/utils/running'

const { repo, repoId, base, canRead, canFix } = await useRepoChecklist()
useHead({ title: () => `${repo.value.fullPath} fixes` })
if (!canRead) await navigateTo(base, { replace: true })
const { when } = useWhen()

const { data, refresh } = await useFetch<{ fixes: FixSummary[] }>('/api/fixes', { query: { repositoryId: repoId }, key: `fixes-${repoId}`, default: () => ({ fixes: [] }) })
const reload = useBatched(() => refresh())
useLive(['fix.changed'], (e) => {
  if (e.type === 'resync' || ('repositoryId' in e && e.repositoryId === repoId)) reload()
})
const rows = computed(() => data.value.fixes.map((f) => ({ ...f, live: fixLive(f) })))
const requestName = computed(() => data.value.fixes[0]?.requestName ?? 'pull request')
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>Fixes</h1>
        <p class="lede">Drafted changes for Open items. Nothing reaches the repository until you open a {{ requestName }}.</p>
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
            <tr v-for="f in rows" :key="f.id">
              <td><NuxtLink :to="`${base}/fixes/${f.id}`">{{ f.title }}</NuxtLink></td>
              <td class="mono">{{ f.groupIds.join(', ') }}</td>
              <td><LiveProgress v-if="f.live" :live="f.live" /><span v-else class="fix-state" :data-state="f.state"><span class="mark" aria-hidden="true" />{{ fixStateLabel(f) }}</span></td>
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

<script setup lang="ts">
import type { Severity, Status } from '@astra/core'
import { CAT_LABEL, SEVERITIES } from '~/utils/labels'
import { stateLine } from '~/utils/events'

const { repo, repoId, active, refresh, base, canRead, canImport, canExport } = await useRepoChecklist()
useHead({ title: () => `${repo.value.fullPath} overview` })
const api = useApi()
const fetcher = useRequestFetch()

interface Summary {
  checklist: { id: string; version: number; release: number; benchmarkTitle: string; benchmarkSlug: string; benchmarkVersionId: string }
  counts: Record<Severity, Record<Status, number>>
  total: number
  reviews: { overdue: number; dueSoon: number; flagged: number }
  strip: { id: string; groupId: string; status: Status; severity: Severity; title: string; needsRereview: boolean }[]
  upgrade: { versionId: string; version: number; release: number } | null
}
const { data: summary, refresh: refreshSummary } = await useAsyncData(`summary-${repoId}`, () =>
  active.value ? fetcher<Summary>(`/api/checklists/${active.value.id}/summary`) : Promise.resolve(null), { watch: [() => active.value?.id] })

const note = ref('')
async function onCreated(r: { note?: string }) {
  note.value = r.note ?? ''
  await refresh()
  await refreshSummary()
}

const reload = useBatched(async () => { await refresh(); await refreshSummary() })
useLive(['item.changed', 'checklist.changed'], (e) => {
  if (e.type === 'resync' || (e.type === 'checklist.changed' && e.repositoryId === repoId) || ('checklistId' in e && e.checklistId === active.value?.id)) reload()
})

const sum = (status: Status) => SEVERITIES.reduce((n, s) => n + (summary.value?.counts[s][status] ?? 0), 0)
const openByCat = computed(() => SEVERITIES.map((s) => `${summary.value?.counts[s].open ?? 0} ${CAT_LABEL[s]}`).join(', '))
const reviewed = computed(() => (summary.value ? summary.value.total - sum('not_reviewed') : 0))
const stripItems = computed(() => (summary.value?.strip ?? []).map((i) => ({ ...i, stateLine: stateLine(i) })))

const upgradeOpen = ref(false)
const upgrading = ref(false)
const upgradeError = ref('')
async function upgrade() {
  if (!summary.value?.upgrade || !active.value) return
  upgrading.value = true
  upgradeError.value = ''
  try {
    await api(`/api/checklists/${active.value.id}/upgrade`, { method: 'POST', body: { toVersionId: summary.value.upgrade.versionId } })
    upgradeOpen.value = false
    note.value = `The checklist is now on V${summary.value.upgrade.version}R${summary.value.upgrade.release}. Rules whose text changed are flagged for another look.`
    await refresh()
    await refreshSummary()
  } catch (e) {
    upgradeError.value = errorText(e)
  } finally {
    upgrading.value = false
  }
}
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>Overview</h1>
        <p class="lede">
          <span class="mono">{{ repo.fullPath }}</span>, {{ repo.teamName }}.
          <template v-if="summary">{{ reviewed }} of {{ summary.total }} rules reviewed on <span :title="summary.checklist.benchmarkTitle">{{ summary.checklist.benchmarkSlug.toUpperCase() }} STIG</span> V{{ summary.checklist.version }}R{{ summary.checklist.release }}.</template>
        </p>
      </div>
      <div v-if="summary && canExport" class="actions">
        <ExportMenu :checklist-id="summary.checklist.id" />
      </div>
    </div>

    <p v-if="note" class="notice" role="status">{{ note }}</p>
    <p v-if="!canRead" class="panel muted">Your role here is report reader. The reporting view for this repository arrives with the Reporting page.</p>
    <StartChecklist v-else-if="!active" :repository-id="repoId" :can-import="canImport" @created="onCreated" />

    <template v-else-if="summary">
      <div v-if="summary.upgrade" class="notice upgrade">
        <p><strong>{{ summary.checklist.benchmarkSlug.toUpperCase() }} STIG V{{ summary.upgrade.version }}R{{ summary.upgrade.release }} is available.</strong> Your answers carry forward; rules whose text changed are flagged for another look.</p>
        <div class="actions">
          <NuxtLink class="btn" data-size="sm" to="/library">See what changed</NuxtLink>
          <GhostButton v-if="canImport" class="btn" data-size="sm" @click="upgradeOpen = true">Move to the new release</GhostButton>
        </div>
      </div>

      <section class="panel" aria-labelledby="strip-h">
        <h2 id="strip-h">Every rule in the checklist</h2>
        <RuleStrip :items="stripItems" :base="base" @navigate="(href) => navigateTo(href)" />
      </section>

      <section class="stat-grid tiles" aria-label="Counts">
        <NuxtLink class="stat" :to="`${base}/checklist?status=open`"><span>Open findings</span><b>{{ sum('open') }}</b><span>{{ openByCat }}</span></NuxtLink>
        <NuxtLink class="stat" :to="`${base}/checklist?status=not_reviewed`"><span>Not reviewed</span><b>{{ sum('not_reviewed') }}</b><span>of {{ summary.total }} rules</span></NuxtLink>
        <NuxtLink class="stat" :to="`${base}/checklist?review=${summary.reviews.overdue ? 'overdue' : 'due_soon'}`"><span>Reviews due</span><b>{{ summary.reviews.overdue + summary.reviews.dueSoon }}</b><span>{{ summary.reviews.overdue }} overdue, {{ summary.reviews.dueSoon }} due soon</span></NuxtLink>
        <NuxtLink class="stat" :to="`${base}/checklist?review=flagged`"><span>Need another look</span><b>{{ summary.reviews.flagged }}</b><span>Flagged after a change or a due date</span></NuxtLink>
      </section>

      <div class="two">
        <section class="panel" aria-labelledby="waiting-h">
          <h2 id="waiting-h">Waiting for your review</h2>
          <p class="muted">No scans yet. Add an AI provider to start scanning.</p>
        </section>
        <section class="panel" aria-labelledby="trend-h">
          <h2 id="trend-h">Open findings over time</h2>
          <p class="muted">The trend appears after the first scan.</p>
        </section>
      </div>

      <ConfirmDialog v-if="summary.upgrade" v-model:open="upgradeOpen" :title="`Move to V${summary.upgrade.version}R${summary.upgrade.release}?`" confirm-label="Move the checklist" :busy="upgrading" @confirm="upgrade">
        <p>The current checklist is kept as an archived record. A new one is created on the new release with every answer carried over.</p>
        <p v-if="upgradeError" class="error-text" role="alert">{{ upgradeError }}</p>
      </ConfirmDialog>
    </template>
  </div>
</template>

<style scoped>
.upgrade { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; }
.tiles { margin: 20px 0; }
.tiles .stat { background: var(--astra-panel); color: inherit; text-decoration: none; display: grid; gap: 6px; }
.tiles .stat:hover { border-color: var(--astra-line-strong); background: var(--astra-hover); }
.two { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 20px; }
.two .panel + .panel { margin-top: 0; }
</style>

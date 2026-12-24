<script setup lang="ts">
import { pointLabels, type ReportResponse } from '~/utils/reports'
import type { Severity, Status } from '@astra/core'
import { CAT_LABEL, SEVERITIES } from '~/utils/labels'
import { stateLine } from '~/utils/events'
import { CAUSE_LABEL, CONFIDENCE_LABEL, SCAN_STATE_LABEL, type Proposal, type ScanRow } from '~/utils/scans'

const { repo, repoId, active, refresh, base, canRead, canImport, canExport, canDecide, canScan } = await useRepoChecklist()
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

const { data: waiting, refresh: refreshWaiting } = await useAsyncData(`waiting-${repoId}`, () =>
  active.value && canRead ? fetcher<Proposal[]>(`/api/checklists/${active.value.id}/proposals`) : Promise.resolve([]), { watch: [() => active.value?.id], default: () => [] })

const note = ref('')
async function onCreated(r: { note?: string }) {
  note.value = r.note ?? ''
  await refresh()
  await refreshSummary()
}

const reload = useBatched(async () => { await refresh(); await Promise.all([refreshSummary(), refreshWaiting()]) })
// The small trend on this page is the report's own series, so the two can never disagree.
// The newest scan that has finished, to say which commit the answers on this page were read from.
const { data: scanList, refresh: refreshScans } = await useFetch<ScanRow[]>('/api/scans', { query: { repositoryId: repoId }, key: `scans-${repoId}`, default: () => [], lazy: true })
const lastScan = computed(() => scanList.value.find((s) => s.finishedAt))
const { when } = useWhen()
const { data: yearReport } = await useFetch<ReportResponse>('/api/reports', { query: { repositoryId: repoId }, key: `report-overview-${repoId}`, lazy: true })
const trend = computed(() => (yearReport.value?.report.series ?? []).map((d) => ({ key: d.day, ...pointLabels(d.day, false), value: d.needsWork })))

useLive(['item.changed', 'checklist.changed', 'proposal.changed', 'scan.finished'], (e) => {
  if (e.type === 'scan.finished' || e.type === 'resync') void refreshScans()
  if (e.type === 'resync' || (e.type === 'checklist.changed' && e.repositoryId === repoId) || ('checklistId' in e && e.checklistId === active.value?.id)) reload()
})

const sum = (status: Status) => SEVERITIES.reduce((n, s) => n + (summary.value?.counts[s][status] ?? 0), 0)
const openByCat = computed(() => SEVERITIES.map((s) => `${summary.value?.counts[s].open ?? 0} ${CAT_LABEL[s]}`).join(', '))
const reviewed = computed(() => (summary.value ? summary.value.total - sum('not_reviewed') : 0))
const stripItems = computed(() => (summary.value?.strip ?? []).map((i) => ({ ...i, stateLine: stateLine(i) })))

// Proposals a scan made that wait for a person. Bulk accept only takes the ones the server judges safe.
const WAITING_SHOWN = 8
const guardedCatI = (p: Proposal) => p.status === 'not_a_finding' && (p.severity === 'high' || p.severityOverride === 'high')
const regressions = computed(() => waiting.value.filter((p) => p.regression))
const bulkCount = computed(() => waiting.value.filter((p) => p.confidence === 'high' && !guardedCatI(p)).length)
const titles = computed(() => new Map((summary.value?.strip ?? []).map((i) => [i.groupId, i.title])))
const bulkBusy = ref(false)
const bulkError = ref('')
const bulkConfirm = ref<string[] | null>(null)
const bulkOpen = computed({ get: () => bulkConfirm.value !== null, set: (v) => { if (!v) bulkConfirm.value = null } })
async function bulkAccept(confirm = false) {
  if (!active.value) return
  bulkBusy.value = true
  bulkError.value = ''
  try {
    const out = await api<{ accepted: string[]; skipped: { groupId: string; reason: string }[] }>('/api/proposals/bulk-accept', { method: 'POST', body: { checklistId: active.value.id, ...(confirm ? { confirm: true } : {}) } })
    bulkConfirm.value = null
    note.value = `Accepted ${out.accepted.length} ${out.accepted.length === 1 ? 'proposal' : 'proposals'}.${out.skipped.length ? ` ${out.skipped.length} still ${out.skipped.length === 1 ? 'needs' : 'need'} your own look.` : ''}`
    await Promise.all([refreshSummary(), refreshWaiting()])
  } catch (e) {
    const err = e as { statusCode?: number; data?: { data?: { confirm?: boolean; groupIds?: string[] } } }
    if (err.statusCode === 409 && err.data?.data?.confirm) bulkConfirm.value = err.data.data.groupIds ?? []
    else bulkError.value = errorText(e)
  } finally {
    bulkBusy.value = false
  }
}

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
        <p v-if="lastScan" class="muted last-scan">
          Last scan: <NuxtLink :to="`${base}/scans/${lastScan.id}`">{{ when(lastScan.finishedAt) }}</NuxtLink>,
          <span class="mono">{{ lastScan.ref }}</span><template v-if="lastScan.commitSha"> at commit <span class="mono" :title="lastScan.commitSha">{{ lastScan.commitSha.slice(0, 7) }}</span></template>,
          {{ (SCAN_STATE_LABEL[lastScan.state] ?? lastScan.state).toLowerCase() }}.
        </p>
      </div>
      <div v-if="summary && canExport" class="actions">
        <ExportMenu :checklist-id="summary.checklist.id" />
      </div>
    </div>

    <p v-if="note" class="notice" role="status">{{ note }}</p>
    <p v-if="!canRead" class="panel muted">Your role here is report reader. <NuxtLink :to="`${base}/reporting`">Open the report for this repository.</NuxtLink></p>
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

      <section v-if="regressions.length" class="panel red" aria-labelledby="red-h">
        <h2 id="red-h">Turned red since the last scan</h2>
        <p class="muted">These rules were Not a finding and the scan now proposes Open. Each one says what changed.</p>
        <ul class="waiting">
          <li v-for="p in regressions" :key="p.id">
            <NuxtLink :to="`${base}/checklist/${p.groupId}`" class="mono">{{ p.groupId }}</NuxtLink>
            <span v-for="c in p.regression!.causes" :key="c" class="tag" :data-tone="c === 'nothing_relevant_changed' ? 'warn' : undefined">{{ CAUSE_LABEL[c] }}</span>
            <span class="w-title">{{ titles.get(p.groupId) }}</span>
          </li>
        </ul>
      </section>

      <div class="two">
        <section class="panel" aria-labelledby="waiting-h">
          <div class="waiting-head">
            <h2 id="waiting-h">Waiting for your review</h2>
            <GhostButton v-if="canDecide && bulkCount > 0" class="btn" data-size="sm" :loading="bulkBusy" @click="bulkAccept()">Accept {{ bulkCount }} high-confidence {{ bulkCount === 1 ? 'proposal' : 'proposals' }}</GhostButton>
          </div>
          <p v-if="bulkError" class="error-text" role="alert">{{ bulkError }}</p>
          <p v-if="waiting.length === 0" class="muted">
            Nothing is waiting. <NuxtLink v-if="canScan" :to="`${base}/scans`">Start a scan</NuxtLink><template v-else>Proposals from scans appear here.</template>
          </p>
          <template v-else>
            <ul class="waiting">
              <li v-for="p in waiting.slice(0, WAITING_SHOWN)" :key="p.id">
                <NuxtLink :to="`${base}/checklist/${p.groupId}`" class="mono">{{ p.groupId }}</NuxtLink>
                <StatusChip :status="p.status" />
                <span class="muted conf">{{ CONFIDENCE_LABEL[p.confidence] }}</span>
                <span v-if="p.flags.needsCloserLook" class="tag" data-tone="warn">Needs a closer look</span>
                <span v-else-if="guardedCatI(p)" class="tag" data-tone="warn">CAT I, accept one at a time</span>
                <span class="w-title">{{ titles.get(p.groupId) }}</span>
              </li>
            </ul>
            <p class="muted more">
              <NuxtLink :to="`${base}/checklist?proposed=1`">{{ waiting.length > WAITING_SHOWN ? `See all ${waiting.length} in the checklist` : 'See them in the checklist' }}</NuxtLink>
            </p>
          </template>
        </section>
        <section class="panel" aria-labelledby="trend-h">
          <h2 id="trend-h">Open findings this year</h2>
          <TrendLine v-if="trend.length > 1" :points="trend" label="Open findings over this year" unit="open" />
          <p v-else class="muted">The trend appears once there is more than a month of history.</p>
          <p class="muted more"><NuxtLink :to="`${base}/reporting`">Open the report</NuxtLink></p>
        </section>
      </div>

      <ConfirmDialog v-model:open="bulkOpen" title="Mark CAT I rules Not applicable?" confirm-label="Accept them all" :busy="bulkBusy" @confirm="bulkAccept(true)">
        <p>Accepting the high-confidence proposals would mark these CAT I rules Not applicable:</p>
        <p class="mono">{{ (bulkConfirm ?? []).join(', ') }}</p>
        <p v-if="bulkError" class="error-text" role="alert">{{ bulkError }}</p>
      </ConfirmDialog>

      <ConfirmDialog v-if="summary.upgrade" v-model:open="upgradeOpen" :title="`Move to V${summary.upgrade.version}R${summary.upgrade.release}?`" confirm-label="Move the checklist" :busy="upgrading" @confirm="upgrade">
        <p>The current checklist is kept as an archived record. A new one is created on the new release with every answer carried over.</p>
        <p v-if="upgradeError" class="error-text" role="alert">{{ upgradeError }}</p>
      </ConfirmDialog>
    </template>
  </div>
</template>

<style scoped>
.last-scan { margin: 4px 0 0; }
.upgrade { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; }
.tiles { margin: 20px 0; }
.tiles .stat { background: var(--astra-panel); color: inherit; text-decoration: none; display: grid; gap: 6px; }
.tiles .stat:hover { border-color: var(--astra-line-strong); background: var(--astra-hover); }
.two { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 20px; }
.two .panel + .panel { margin-top: 0; }
.red { margin-bottom: 20px; border-left: 3px solid var(--astra-open); }
.waiting-head { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.waiting-head h2 { margin: 0; }
.waiting { list-style: none; margin: 0; padding: 0; }
.waiting li { display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; padding: 8px 0; border-top: 1px solid var(--astra-line); }
.waiting .tag { margin-left: 0; }
.conf { font-size: 13px; }
.w-title { flex: 1 1 100%; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.more { margin: 8px 0 0; }
</style>

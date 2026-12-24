<script setup lang="ts">
import type { Status } from '@astra/core'
import { CONFIDENCE_LABEL, PHASES, PHASE_LABEL, SCAN_STATE_LABEL, compact, scanActive, scopeLabel, quietMinutes, rawTokens, tokenBreakdown, type Confidence, type ScanRow } from '~/utils/scans'

const { repo, base, canRead, canScan } = await useRepoChecklist()
const route = useRoute()
const scanId = String(route.params.id)
if (!canRead) await navigateTo(base, { replace: true })
const api = useApi()
const fetcher = useRequestFetch()
const { when, clock } = useWhen()

interface Summary { state?: string; proposals?: number; reconfirmed?: number; manualReview?: number; undetermined?: string[]; reasons?: Record<string, string>; modelFailures?: { role: string; error: string }[] }
interface View extends ScanRow { proposals: { id: string; groupId: string; status: Status; confidence: Confidence; state: string }[]; summary: Summary | null }
interface ScanEvent { seq: number; at: string; worker: string; kind: string; payload: { name?: string | null; summary?: string; phase?: string; groupId?: string; status?: Status; confidence?: Confidence } }

const scanReq = useAsyncData(`scan-${scanId}`, () => fetcher<View>(`/api/scans/${scanId}`))
const firstReq = useAsyncData(`scan-events-${scanId}`, () => fetcher<{ events: ScanEvent[]; last: number }>(`/api/scans/${scanId}/events`))
await Promise.all([scanReq, firstReq])
const { data: scan, refresh } = scanReq
if (!scan.value) throw createError({ statusCode: 404, statusMessage: 'That scan was not found.', fatal: true })
useHead({ title: () => `Scan of ${repo.value.fullPath}` })

// What the page shows is built up from the scan's events, so a reload and a live update give the same picture.
const ACTIVITY_KEPT = 300
const activity = ref<ScanEvent[]>([])
const workers = ref<Map<string, { last: string; tool: string; at: string }>>(new Map())
const results = ref<Map<string, { status: Status; confidence: Confidence }>>(new Map())
let last = 0
// When the scan last showed anything, and a clock that moves while the page is open, to say so when it goes quiet.
const lastAt = ref<string>()
const now = ref(Date.now())
let clockTimer: ReturnType<typeof setInterval> | undefined
// eslint-disable-next-line no-restricted-globals -- A local clock for the quiet notice. It asks the server for nothing.
onMounted(() => { clockTimer = setInterval(() => { now.value = Date.now() }, 20_000) })
onBeforeUnmount(() => clearInterval(clockTimer))
function take(events: ScanEvent[]) {
  if (events.length === 0) return
  const w = new Map(workers.value)
  const r = new Map(results.value)
  for (const e of events) {
    if (e.seq <= last) continue
    last = e.seq
    lastAt.value = e.at
    // An answer is what a worker said; the assessment that follows in step 4 is that answer after its citations were checked.
    if ((e.kind === 'answer' || e.kind === 'assessment') && e.payload.groupId && e.payload.status) {
      if ((e.payload.status as string) === 'undetermined') r.delete(e.payload.groupId)
      else r.set(e.payload.groupId, { status: e.payload.status, confidence: e.payload.confidence ?? 'low' })
    }
    else if (e.worker) w.set(e.worker, { last: e.payload.summary ?? '', tool: e.payload.name ?? e.kind, at: e.at })
  }
  workers.value = w
  results.value = r
  activity.value = [...activity.value, ...events.filter((e) => e.kind !== 'counters' && e.kind !== 'assessment' && e.kind !== 'answer')].slice(-ACTIVITY_KEPT)
}
take(firstReq.data.value?.events ?? [])

let loading = false
let again = false
async function catchUp() {
  if (loading) { again = true; return }
  loading = true
  try {
    do {
      again = false
      for (;;) {
        const page = await api<{ events: ScanEvent[]; last: number }>(`/api/scans/${scanId}/events`, { query: { after: last } })
        take(page.events)
        if (page.events.length < 1000) break
      }
      await refresh()
    } while (again)
  } finally {
    loading = false
  }
}
onMounted(() => { if ((firstReq.data.value?.events.length ?? 0) >= 1000) void catchUp() })
useLive(['scan.progress', 'scan.finished'], (e) => {
  if (e.type === 'resync' || ('scanId' in e && e.scanId === scanId)) void catchUp()
})

const active = computed(() => scanActive(scan.value!.state))
const quiet = computed(() => (scan.value!.state === 'running' ? quietMinutes(lastAt.value, now.value) : null))
const heading = computed(() => (scan.value!.state === 'running' ? 'The scan is running' : scan.value!.state === 'queued' ? 'The scan is waiting to start' : `Scan: ${(SCAN_STATE_LABEL[scan.value!.state] ?? scan.value!.state).toLowerCase()}`))
const phaseAt = computed(() => (scan.value!.phase ? PHASES.indexOf(scan.value!.phase) : -1))
const phaseState = (i: number) => (!active.value && scan.value!.state === 'completed' ? 'done' : i < phaseAt.value ? 'done' : i === phaseAt.value ? (active.value ? 'current' : 'stopped') : 'pending')
const c = computed(() => scan.value!.counters)
const answered = computed(() => c.value.answered ?? c.value.assessed ?? 0)
const resultRows = computed(() => [...results.value.entries()].map(([groupId, r]) => ({ groupId, ...r })).reverse())
const workerRows = computed(() => [...workers.value.entries()].map(([name, w]) => ({ name, ...w })))
const duration = computed(() => {
  const s = scan.value!
  if (!s.finishedAt) return null
  const sec = Math.max(0, Math.round((new Date(s.finishedAt).getTime() - new Date(s.createdAt).getTime()) / 1000))
  return sec < 60 ? `${sec} seconds` : `${Math.floor(sec / 60)} min ${sec % 60} s`
})
// Worker names carry the benchmark's short name in front ("asd-session-2"); every worker shares it, so it is left out.
const prefix = computed(() => {
  const firsts = new Set([...workers.value.keys()].filter((n) => n !== 'profile' && n !== 'verify').map((n) => n.split('-')[0]))
  return firsts.size === 1 ? `${[...firsts][0]}-` : ''
})
function workerName(n: string): string {
  if (n === 'profile') return 'System profile'
  if (n === 'verify') return 'Second review'
  const rest = prefix.value && n.startsWith(prefix.value) ? n.slice(prefix.value.length) : n
  return rest.replace(/-/g, ' ').replace(/^./, (ch) => ch.toUpperCase())
}
const newestFirst = computed(() => [...activity.value].reverse())
const REASON: Record<string, string> = { model: 'the model said the code does not answer it', no_evidence: 'none of the code it cited could be confirmed', no_answer: 'the model gave no answer', malformed_reply: 'the model answered in a form that could not be read', provider_error: 'the model provider failed', budget: 'the token limit was reached', step_limit: 'the model ran out of steps', stopped: 'the scan was stopped' }
const reasonText = (r: string | undefined) => (r ? (REASON[r] ?? r.replace(/_/g, ' ')) : '')

const stopOpen = ref(false)
const stopping = ref(false)
const stopError = ref('')
async function stop() {
  stopping.value = true
  stopError.value = ''
  try {
    await api(`/api/scans/${scanId}/stop`, { method: 'POST' })
    stopOpen.value = false
    await refresh()
  } catch (e) {
    stopError.value = errorText(e)
  } finally {
    stopping.value = false
  }
}
</script>

<template>
  <div v-if="scan">
    <nav class="crumbs muted" aria-label="Breadcrumb"><NuxtLink :to="`${base}/scans`">Scans</NuxtLink> / {{ when(scan.createdAt) }}</nav>
    <div class="page-head">
      <div>
        <h1 aria-live="polite">{{ heading }}</h1>
        <p class="lede">
          {{ scopeLabel(scan.scope) }} on <span class="mono">{{ scan.ref }}</span><template v-if="scan.commitSha"> at <span class="mono">{{ scan.commitSha.slice(0, 7) }}</span></template><template v-if="scan.startedByName">, started by {{ scan.startedByName }}</template>, {{ when(scan.createdAt) }}.
          <template v-if="scan.models.assess">Model: <span class="mono">{{ scan.models.assess }}</span>.</template>
        </p>
      </div>
      <div v-if="active && canScan" class="actions"><GhostButton class="btn" @click="stopOpen = true">Stop scan</GhostButton></div>
    </div>

    <p v-if="scan.error" class="notice error-text" role="alert">{{ scan.error }}</p>
    <p v-if="quiet !== null" class="notice" role="status">
      Nothing has happened for {{ quiet }} minutes. The scan is most likely waiting for the model to answer one request. A request that gets no answer is given up after 3 minutes and tried once more, then the scan carries on without that worker's remaining rules. Every answer so far is saved, and Stop scan keeps them.
    </p>
    <div v-if="scan.summary" class="notice done" role="status">
      <p>
        <strong>{{ scan.summary.proposals ?? 0 }} {{ scan.summary.proposals === 1 ? 'proposal waits' : 'proposals wait' }} for review.</strong>
        <template v-if="scan.summary.reconfirmed">{{ scan.summary.reconfirmed }} existing {{ scan.summary.reconfirmed === 1 ? 'answer was' : 'answers were' }} confirmed again.</template>
        <template v-if="scan.summary.manualReview">{{ scan.summary.manualReview }} CAT I {{ scan.summary.manualReview === 1 ? 'rule needs' : 'rules need' }} a person's decision.</template>
        <template v-if="scan.summary.undetermined?.length">{{ scan.summary.undetermined.length }} could not be decided.</template>
      </p>
      <NuxtLink class="btn" data-size="sm" :to="base">Review the proposals</NuxtLink>
    </div>
    <p v-for="(f, n) in scan.summary?.modelFailures ?? []" :key="n" class="notice error-text" role="alert">The {{ f.role }} model failed: {{ f.error }}</p>

    <ol class="phases panel" aria-label="Phases">
      <li v-for="(p, i) in PHASES" :key="p" :data-state="phaseState(i)" :aria-current="phaseState(i) === 'current' ? 'step' : undefined">
        <span class="bar" aria-hidden="true" />
        <span class="name">{{ i + 1 }}. {{ PHASE_LABEL[p] }}</span>
        <span class="visually-hidden">{{ phaseState(i) === 'done' ? 'done' : phaseState(i) === 'current' ? 'in progress' : phaseState(i) === 'stopped' ? 'stopped here' : 'not started' }}</span>
      </li>
    </ol>

    <section class="stat-grid tiles" aria-label="Progress">
      <div class="stat">
        <span>Rules answered</span><b>{{ answered }} <small>of {{ c.planned ?? 0 }}</small></b>
        <GhostProgress class="meter" label="Rules answered" :value="answered" :max="Math.max(1, c.planned ?? 0)" :style="{ '--p': `${Math.min(100, 100 * answered / Math.max(1, c.planned ?? 0))}%` }" />
        <span>{{ c.assessed ?? 0 }} checked and final</span>
      </div>
      <div class="stat">
        <span>Tokens</span><b>{{ compact(scan.tokensUsed) }} <small>of {{ compact(scan.tokenBudget) }}</small></b>
        <GhostProgress class="meter" label="Tokens used" :value="scan.tokensUsed" :max="Math.max(1, scan.tokenBudget)" :style="{ '--p': `${Math.min(100, 100 * scan.tokensUsed / Math.max(1, scan.tokenBudget))}%` }" />
        <span v-if="rawTokens(c.tokenDetail, scan.tokensUsed)">Counted toward the limit. {{ compact(rawTokens(c.tokenDetail, scan.tokensUsed) ?? 0) }} tokens in all; repeated input the provider cached counts a quarter.</span>
        <span v-if="tokenBreakdown(c.tokenDetail)">{{ tokenBreakdown(c.tokenDetail) }}</span>
      </div>
      <div class="stat"><span>Results</span><b>{{ c.open ?? 0 }} <small>open</small></b><span>{{ c.notAFinding ?? 0 }} not a finding, {{ c.notApplicable ?? 0 }} not applicable, {{ c.undetermined ?? 0 }} undecided</span></div>
      <div class="stat"><span>{{ duration ? 'Took' : 'Started' }}</span><b class="small">{{ duration ?? clock(scan.createdAt) }}</b><span>{{ scan.depth === 'deep' ? 'Deep, with a second review' : 'Standard depth' }}</span></div>
    </section>

    <div class="cols">
      <section class="panel" aria-labelledby="workers-h">
        <h2 id="workers-h">Workers</h2>
        <p v-if="workerRows.length === 0" class="muted">{{ active ? 'No worker has started yet.' : 'This scan recorded no worker activity.' }}</p>
        <ul v-else class="workers">
          <li v-for="w in workerRows" :key="w.name">
            <p class="w-name">{{ workerName(w.name) }}<span class="muted">{{ clock(w.at) }}</span></p>
            <p class="mono w-last">{{ w.tool }} <span class="muted">{{ w.last }}</span></p>
          </li>
        </ul>
      </section>

      <div class="main">
        <section class="panel" aria-labelledby="results-h">
          <h2 id="results-h">{{ active ? 'Results so far' : 'Results' }}</h2>
          <p v-if="resultRows.length === 0" class="muted">{{ active ? 'Answers appear here as each worker records them. Their citations are checked in step 4 before they become proposals.' : 'No rule got a result from the model in this scan.' }}</p>
          <div v-else class="table-scroll results">
            <table class="plain">
              <thead><tr><th>Rule</th><th>Scan proposes</th><th>Confidence</th></tr></thead>
              <tbody>
                <tr v-for="r in resultRows" :key="r.groupId">
                  <td><NuxtLink class="mono" :to="`${base}/checklist/${r.groupId}`">{{ r.groupId }}</NuxtLink></td>
                  <td><StatusChip :status="r.status" /></td>
                  <td>{{ CONFIDENCE_LABEL[r.confidence] }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <template v-if="scan.summary?.undetermined?.length">
            <h3>Could not be decided</h3>
            <ul class="undecided">
              <li v-for="g in scan.summary.undetermined" :key="g"><NuxtLink class="mono" :to="`${base}/checklist/${g}`">{{ g }}</NuxtLink><span class="muted">{{ reasonText(scan.summary.reasons?.[g]) }}</span></li>
            </ul>
          </template>
        </section>

        <section class="panel" aria-labelledby="activity-h">
          <h2 id="activity-h">Activity</h2>
          <p v-if="activity.length === 0" class="muted">Nothing yet.</p>
          <div v-else class="log" tabindex="0" role="log" aria-label="Scan activity, newest first">
            <div v-for="e in newestFirst" :key="e.seq" class="entry" :data-kind="e.kind">
              <span class="muted">{{ clock(e.at) }}</span>
              <span>{{ e.worker ? workerName(e.worker) : 'Scan' }}</span>
              <span>{{ e.kind === 'phase' ? 'phase' : (e.payload.name ?? e.kind) }}</span>
              <span class="what">{{ e.kind === 'phase' ? PHASE_LABEL[e.payload.phase ?? ''] : e.kind === 'finished' ? 'Finished' : e.payload.summary }}</span>
            </div>
          </div>
        </section>
      </div>
    </div>

    <ConfirmDialog v-model:open="stopOpen" title="Stop this scan?" confirm-label="Stop scan" :busy="stopping" @confirm="stop">
      <p>What it has already assessed is kept and turned into proposals. The rest is left as it was.</p>
      <p v-if="stopError" class="error-text" role="alert">{{ stopError }}</p>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.done { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; }
.done p { margin: 0; }
.phases { list-style: none; margin: 0 0 20px; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 14px; }
.phases li { display: grid; gap: 8px; color: var(--astra-muted); }
.phases .bar { height: 5px; border-radius: 3px; background: var(--astra-line-strong); }
.phases li[data-state='done'] { color: var(--astra-text); }
.phases li[data-state='done'] .bar { background: var(--astra-naf); }
.phases li[data-state='current'] { color: var(--astra-text); font-weight: 600; }
.phases li[data-state='current'] .bar { background: var(--astra-accent); }
.phases li[data-state='stopped'] .bar { background: repeating-linear-gradient(90deg, var(--astra-open) 0 6px, transparent 6px 10px); }
@media (max-width: 760px) { .phases { grid-template-columns: minmax(0, 1fr); gap: 8px; } .phases li { grid-template-columns: 40px minmax(0, 1fr); align-items: center; } }
.tiles { margin: 0 0 20px; }
.tiles .stat { background: var(--astra-panel); display: grid; gap: 6px; align-content: start; }
.tiles small { font-size: 15px; font-weight: 400; color: var(--astra-muted); }
.tiles .small { font-size: 20px; }
.meter { height: 6px; border-radius: 3px; background: var(--astra-line-strong); overflow: hidden; }
.meter::before { content: ''; display: block; height: 100%; width: var(--p, 0%); background: var(--astra-accent); }
.cols { display: grid; grid-template-columns: minmax(260px, 1fr) minmax(0, 2fr); gap: 20px; align-items: start; }
.cols .panel + .panel { margin-top: 0; }
.main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; }
@media (max-width: 1000px) { .cols { grid-template-columns: minmax(0, 1fr); } }
.workers { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; max-height: 640px; overflow-y: auto; }
.workers li { border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); padding: 8px 12px; min-width: 0; }
.workers p { margin: 0; }
.w-name { display: flex; justify-content: space-between; gap: 10px; font-weight: 500; }
.w-name .muted { font-weight: 400; font-variant-numeric: tabular-nums; }
.w-last { font-size: 12.5px; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.results { max-height: 420px; overflow-y: auto; }
.undecided { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; max-height: 220px; overflow-y: auto; }
.undecided li { display: flex; flex-wrap: wrap; gap: 4px 10px; }
.log { font-family: var(--astra-mono); font-size: 12.5px; line-height: 1.6; background: var(--astra-ground); border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); padding: 8px 12px; max-height: 360px; overflow: auto; }
.entry { display: grid; grid-template-columns: 9ch 20ch 17ch minmax(0, 1fr); gap: 10px; }
.entry > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.entry .what { white-space: normal; overflow-wrap: anywhere; }
.entry[data-kind='error'], .entry[data-kind='retry'] { color: var(--astra-open-text); }
@media (max-width: 640px) { .entry { grid-template-columns: 9ch minmax(0, 1fr); } .entry .what { grid-column: 1 / -1; } }
</style>

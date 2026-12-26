<script setup lang="ts">
import { defineDataTableColumns } from '@ghostvue/vue'
import { CAT_LABEL, fieldLabel, timeAgo } from '../utils/labels'

useHead({ title: 'STIG library' })

const api = useApi()
const { allowed } = useSession()
const isAdmin = computed(() => allowed('installation.manage'))
const { data, refresh } = await useFetch('/api/library')
useLive(['catalog.changed'], () => { void refresh() })
type Version = NonNullable<typeof data.value>['versions'][number]

const helper = defineDataTableColumns<Version>()
const columns = [
  helper.accessorKey('title', { header: 'Benchmark' }),
  helper.accessorFn('release', { accessorFn: (v) => `V${v.version}R${v.release}`, header: 'Version' }),
  helper.accessorKey('ruleCount', { header: 'Rules' }),
  helper.accessorFn('scanning', { accessorFn: (v) => (v.slug === 'asd' ? 'Supported' : 'Manual checklist only'), header: 'Scanning' }),
  helper.accessorKey('releaseDate', { header: 'Released' }),
  helper.accessorKey('source', { header: 'Came from' }),
]
const SOURCE_LABEL: Record<string, string> = { disa: 'DISA', bundled: 'Bundled with ASTRA', upload: 'Uploaded' }

const versions = computed(() => data.value?.versions ?? [])
const disaOn = computed(() => data.value?.sources.includes('disa') ?? false)
const uploadOn = computed(() => data.value?.sources.includes('upload') ?? false)
const lastChecked = computed(() => (data.value?.lastChecked ?? []).filter((c) => data.value?.sources.some((s) => s === c.source)))
const failedChecks = computed(() => lastChecked.value.filter((c) => c.result === 'error'))
const checkSummary = computed(() => {
  const next = disaOn.value ? 'The next check is tonight at 02:00 UTC.' : 'This installation does not contact DISA. New releases arrive by upload or by upgrading ASTRA.'
  const c = lastChecked.value.find((l) => l.source === (disaOn.value ? 'disa' : 'bundled'))
  if (!c) return disaOn.value ? `DISA has not been checked for new releases yet. ${next}` : next
  if (c.result === 'error') return next
  return `${disaOn.value ? 'DISA was last checked' : 'Last checked'} for new releases ${timeAgo(c.at)}. ${next}`
})

const busy = ref(false)
const message = ref<{ tone: 'ok' | 'error'; text: string } | null>(null)

async function checkNow() {
  busy.value = true
  message.value = null
  try {
    const r = await api<{ result: string; versionIds: string[] }>('/api/library/check', { method: 'POST' })
    await refresh()
    message.value = r.result === 'new_version'
      ? { tone: 'ok', text: `Found and imported ${r.versionIds.length} new release${r.versionIds.length === 1 ? '' : 's'}.` }
      : r.result === 'error'
        ? { tone: 'error', text: 'The check could not reach any source. The reason is shown below.' }
        : { tone: 'ok', text: failedChecks.value.length ? 'No new release found, but not every source answered.' : 'No new release.' }
  } catch (e) {
    message.value = { tone: 'error', text: errorText(e) }
  } finally {
    busy.value = false
  }
}

const files = ref<File[]>([])
async function upload(next: File[]) {
  files.value = next
  const file = next[0]
  if (!file) return
  busy.value = true
  message.value = null
  try {
    const body = new FormData()
    body.append('file', file)
    const r = await api<{ created: boolean; version: number; release: number; ruleCount: number }>('/api/library/upload', { method: 'POST', body })
    message.value = r.created
      ? { tone: 'ok', text: `Imported V${r.version}R${r.release} with ${r.ruleCount} rules.` }
      : { tone: 'ok', text: `V${r.version}R${r.release} is already in the library. Nothing changed.` }
    await refresh()
  } catch (e) {
    message.value = { tone: 'error', text: errorText(e) }
  } finally {
    busy.value = false
    files.value = []
  }
}
function onReject(rejections: { message: string }[]) {
  message.value = { tone: 'error', text: rejections.map((r) => r.message).join(' ') }
}

// Compare two releases of the same benchmark. Defaults to the newest two of the first benchmark that has two.
const selected = ref('')
const fromId = ref('')
const toId = ref('')
watchEffect(() => {
  if (fromId.value && toId.value) return
  const bySlug = new Map<string, Version[]>()
  for (const v of versions.value) bySlug.set(v.slug, [...(bySlug.get(v.slug) ?? []), v])
  const pair = [...bySlug.values()].find((l) => l.length >= 2)
  if (pair) {
    toId.value = pair[0]!.id
    fromId.value = pair[1]!.id
  }
})
const label = (v: Version) => `${v.slug.toUpperCase()} V${v.version}R${v.release}`
type Diff = Awaited<ReturnType<typeof fetchDiff>>
const fetchDiff = (from: string, to: string) => $fetch('/api/library/diff', { query: { from, to } })
const diff = ref<Diff>()
watch([fromId, toId], async ([f, t]) => {
  if (f && t && f !== t) {
    diff.value = await fetchDiff(f, t)
    selected.value = diff.value?.changed[0]?.groupId ?? ''
  } else {
    diff.value = undefined
  }
}, { immediate: true })

const current = computed(() => diff.value?.changed.find((c) => c.groupId === selected.value))
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>STIG library</h1>
        <p class="lede">{{ checkSummary }}</p>
      </div>
      <div v-if="isAdmin" class="actions">
        <GhostFileUpload
          v-if="uploadOn"
          :model-value="files"
          accept=".zip,.xml"
          :max-files="1"
          :max-file-size="20 * 1024 * 1024"
          :disabled="busy"
          @update:model-value="upload"
          @reject="onReject"
        >
          <GhostFileUploadTrigger class="btn">Upload a STIG zip</GhostFileUploadTrigger>
        </GhostFileUpload>
        <GhostButton class="btn" :loading="busy" @click="checkNow">Check now</GhostButton>
      </div>
    </div>

    <p v-if="message" class="notice" :class="{ 'error-text': message.tone === 'error' }" role="status">{{ message.text }}</p>

    <div v-for="c in failedChecks" :key="c.source" class="notice">
      <p class="error-text">{{ SOURCE_LABEL[c.source] ?? c.source }} could not be checked {{ timeAgo(c.at) }}. {{ c.answeredAt ? `The last check that worked was ${timeAgo(c.answeredAt)}.` : 'No check has worked yet.' }}</p>
      <p v-if="c.detail" class="muted">{{ c.detail }}</p>
    </div>

    <section class="panel" aria-labelledby="benchmarks-h">
      <h2 id="benchmarks-h">Benchmarks</h2>
      <p v-if="versions.length === 0" class="muted">No STIG yet. Upload a STIG zip from DISA.</p>
      <div v-else class="table-scroll benchmarks">
        <GhostDataTable :data="versions" :columns="columns" :get-row-id="(v) => v.id" :enable-pagination="false" aria-labelledby="benchmarks-h">
          <GhostDataTableTable :columns="columns" class="plain">
            <template #releaseDate="{ value }">{{ value ?? 'Not stated' }}</template>
            <template #source="{ value }">{{ SOURCE_LABEL[value] ?? value }}</template>
            <template #scanning="{ value }"><span :class="{ muted: value !== 'Supported' }">{{ value }}</span></template>
          </GhostDataTableTable>
        </GhostDataTable>
      </div>
      <p class="muted foot">Any XCCDF STIG works as a manual checklist. Scanning needs a rule pack; ASD has one.</p>
    </section>

    <section v-if="versions.length >= 2" class="panel" aria-labelledby="diff-h">
      <div class="page-head">
        <h2 id="diff-h">What changed between releases</h2>
        <div class="row">
          <label class="row"><span class="muted">From</span>
            <select v-model="fromId" class="select"><option v-for="v in versions" :key="v.id" :value="v.id">{{ label(v) }}</option></select>
          </label>
          <label class="row"><span class="muted">to</span>
            <select v-model="toId" class="select"><option v-for="v in versions" :key="v.id" :value="v.id">{{ label(v) }}</option></select>
          </label>
          <GhostButton class="btn" data-variant="primary" disabled title="Available once a checklist uses this benchmark">Upgrade a checklist</GhostButton>
        </div>
      </div>

      <p v-if="fromId === toId" class="muted">Choose two different releases to compare.</p>
      <template v-else-if="diff">
        <div class="stat-grid">
          <div class="stat"><b>{{ diff.unchanged }}</b><span>Unchanged. Status and notes carry forward.</span></div>
          <div class="stat"><b>{{ diff.changed.length }}</b><span>Changed. Kept, and flagged for re-review.</span></div>
          <div class="stat"><b>{{ diff.added.length }}</b><span>Added. Starts as Not reviewed.</span></div>
          <div class="stat"><b>{{ diff.removed.length }}</b><span>Removed. Kept in the archived checklist.</span></div>
        </div>

        <div v-if="diff.changed.length || diff.added.length || diff.removed.length" class="diff-body">
          <ul class="rule-list" aria-label="Rules that differ">
            <li v-for="c in diff.changed" :key="c.groupId">
              <button type="button" class="rule-btn" :aria-pressed="selected === c.groupId" @click="selected = c.groupId">
                <span><span class="mono">{{ c.groupId }}</span> {{ c.fields.map(fieldLabel).join(', ') }} changed</span>
                <CatBadge :severity="c.severity" />
              </button>
            </li>
            <li v-for="r in diff.added" :key="r.groupId" class="rule-static"><span><span class="mono">{{ r.groupId }}</span> Added</span><CatBadge :severity="r.severity" /></li>
            <li v-for="r in diff.removed" :key="r.groupId" class="rule-static"><span><span class="mono">{{ r.groupId }}</span> Removed</span><CatBadge :severity="r.severity" /></li>
          </ul>
          <div v-if="current" class="stack">
            <h3><span class="mono">{{ current.groupId }}</span> {{ current.title }}</h3>
            <div v-for="f in current.fields" :key="f" class="stack">
              <p class="muted">{{ fieldLabel(f) }}</p>
              <p v-if="f === 'severity'">{{ CAT_LABEL[current.text[f]!.from as 'high'] }} became {{ CAT_LABEL[current.text[f]!.to as 'high'] }}.</p>
              <TextDiff v-else :from="current.text[f]!.from" :to="current.text[f]!.to" />
            </div>
          </div>
        </div>
        <p v-else class="muted foot">These two releases have the same rules and the same text.</p>
      </template>
    </section>

    <section v-if="data?.checks.length" class="panel" aria-labelledby="checks-h">
      <h2 id="checks-h">Check history</h2>
      <div class="table-scroll">
        <table class="plain">
          <thead><tr><th>When</th><th>Source</th><th>New release</th></tr></thead>
          <tbody>
            <tr v-for="c in data.checks" :key="c.id">
              <td>{{ timeAgo(c.at) }}</td>
              <td>{{ SOURCE_LABEL[c.source] ?? c.source }}</td>
              <td>{{ c.detail }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<style scoped>
.foot { margin-top: 12px; }
.benchmarks :deep(td:not(:first-child)) { white-space: nowrap; }
.notice { margin-bottom: 16px; }
.diff-body { display: grid; grid-template-columns: minmax(240px, 1fr) minmax(0, 2fr); gap: 20px; margin-top: 16px; }
.rule-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; align-content: start; max-height: 520px; overflow: auto; }
.rule-btn, .rule-static { display: flex; justify-content: space-between; align-items: center; gap: 8px; width: 100%; min-height: 36px; padding: 4px 10px; border: 1px solid var(--astra-line); border-radius: var(--astra-radius-control); background: transparent; color: var(--astra-text); font: inherit; text-align: left; }
.rule-btn { cursor: pointer; }
.rule-btn:hover, .rule-btn[aria-pressed='true'] { background: var(--astra-hover); border-color: var(--astra-line-strong); }
@media (max-width: 800px) { .diff-body { grid-template-columns: minmax(0, 1fr); } }
</style>

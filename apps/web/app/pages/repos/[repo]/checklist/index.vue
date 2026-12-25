<script setup lang="ts">
import { monthName } from '@astra/core/browser'
import type { ItemState, Severity, Status } from '@astra/core'
import { CAT_LABEL, SEVERITIES, STATUSES, STATUS_LABEL } from '~/utils/labels'
import { CONFIDENCE_LABEL, type ProposalBrief } from '~/utils/scans'

const { repo, repoId, active, base, canRead, canImport, canExport, canScan, refresh: refreshLists } = await useRepoChecklist()
useHead({ title: () => `${repo.value.fullPath} checklist` })
if (!canRead || !active.value) await navigateTo(base, { replace: true })
const api = useApi()
const route = useRoute()
const router = useRouter()

interface Item {
  id: string; groupId: string; stigId: string; title: string; severity: Severity; status: Status
  needsRereview: boolean; rereviewReason: string | null; reviewDueAt: string | null; reviewedAt: string | null
  evidenceCount: number; reviewState: 'none' | 'ok' | 'due_soon' | 'overdue'; needsDecision: boolean; proposal: ProposalBrief | null
}
const one = (v: unknown) => (typeof v === 'string' ? v : '')
const filters = reactive({ status: one(route.query.status), severity: one(route.query.severity), review: one(route.query.review), q: one(route.query.q), proposed: one(route.query.proposed), regression: one(route.query.regression), dueMonth: one(route.query.dueMonth) })
const query = computed(() => Object.fromEntries(Object.entries(filters).filter(([, v]) => v)))
const typed = ref(filters.q)
let timer: ReturnType<typeof setTimeout> | undefined
watch(typed, (v) => { clearTimeout(timer); timer = setTimeout(() => { filters.q = v.trim() }, 250) })
watch(query, (q) => { void router.replace({ query: q }) })

const { data: items, refresh, pending } = await useFetch<Item[]>(() => `/api/checklists/${active.value?.id}/items`, { query, default: () => [], immediate: !!active.value })

const reload = useBatched(async () => { await refreshLists(); await refresh() })
useLive(['item.changed', 'checklist.changed', 'proposal.changed'], (e) => {
  if (e.type === 'resync' || (e.type === 'checklist.changed' && e.repositoryId === repoId) || ('checklistId' in e && e.checklistId === active.value?.id)) reload()
})

const any = { value: '', label: 'Any' }
const statusOptions = [{ value: '', label: 'Any status' }, ...STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))]
const severityOptions = [{ value: '', label: 'Any category' }, ...SEVERITIES.map((s) => ({ value: s, label: CAT_LABEL[s] }))]
const reviewOptions = [{ ...any, label: 'Any review state' }, { value: 'overdue', label: 'Review overdue' }, { value: 'due_soon', label: 'Review due soon' }, { value: 'flagged', label: 'Needs another look' }]
const filtered = computed(() => Object.keys(query.value).length > 0)
function clear() { filters.status = ''; filters.severity = ''; filters.review = ''; filters.q = ''; filters.proposed = ''; filters.regression = ''; filters.dueMonth = ''; typed.value = '' }
const day = (d: string) => new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

// Rows ticked for a scan of just those rules.
const chosen = ref<Set<string>>(new Set())
function choose(groupId: string, on: boolean) {
  const next = new Set(chosen.value)
  if (on) next.add(groupId)
  else next.delete(groupId)
  chosen.value = next
}
const scanBusy = ref(false)
async function scanChosen() {
  scanBusy.value = true
  message.value = null
  try {
    const { id } = await api<{ id: string }>('/api/scans', { method: 'POST', body: { repositoryId: repoId, scope: [...chosen.value] } })
    await navigateTo(`${base}/scans/${id}`)
  } catch (e) {
    message.value = { text: errorText(e), tone: 'error' }
  } finally {
    scanBusy.value = false
  }
}

// Merging an existing checklist file: preview first, then apply only what is ticked.
interface Change { groupId: string; title: string; severity: Severity; from: ItemState; to: ItemState }
interface Preview { fileName: string; format: string; version: number | null; release: number | null; versionMismatch: boolean; unmatched: string[]; changes: Change[] }
const file = ref<File | null>(null)
const preview = ref<Preview | null>(null)
const picked = ref<Set<string>>(new Set())
const previewOpen = ref(false)
const busy = ref(false)
const message = ref<{ text: string; tone: 'ok' | 'error' } | null>(null)
const picker = ref<File[]>([])

async function take(f: File | undefined) {
  picker.value = []
  if (!f || !active.value || !canImport) return
  message.value = null
  busy.value = true
  try {
    const body = new FormData()
    body.append('file', f)
    const p = await api<Preview>(`/api/checklists/${active.value.id}/import-preview`, { method: 'POST', body })
    file.value = f
    preview.value = p
    picked.value = new Set(p.changes.map((c) => c.groupId))
    if (p.changes.length === 0 && p.unmatched.length === 0) message.value = { text: `${p.fileName} has the same answers as this checklist. Nothing to import.`, tone: 'ok' }
    else previewOpen.value = true
  } catch (e) {
    message.value = { text: errorText(e), tone: 'error' }
  } finally {
    busy.value = false
  }
}
function onReject() {
  message.value = { text: 'Choose one .ckl or .cklb file of up to 25 MB.', tone: 'error' }
}
function toggle(groupId: string, on: boolean) {
  const next = new Set(picked.value)
  if (on) next.add(groupId)
  else next.delete(groupId)
  picked.value = next
}
async function apply() {
  if (!file.value || !active.value) return
  busy.value = true
  try {
    const body = new FormData()
    body.append('file', file.value)
    body.append('groupIds', JSON.stringify([...picked.value]))
    const r = await api<{ applied: number }>(`/api/checklists/${active.value.id}/import`, { method: 'POST', body })
    previewOpen.value = false
    message.value = { text: `Imported ${r.applied} ${r.applied === 1 ? 'answer' : 'answers'} from ${file.value.name}.`, tone: 'ok' }
    await refresh()
  } catch (e) {
    message.value = { text: errorText(e), tone: 'error' }
    previewOpen.value = false
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <!-- A checklist file can be dropped anywhere on the page. -->
  <GhostFileUpload :model-value="picker" accept=".ckl,.cklb,.xml,.json" :max-files="1" :max-file-size="25 * 1024 * 1024" :disabled="busy || !canImport" @update:model-value="(f) => take(f[0])" @reject="onReject">
    <GhostFileUploadDropzone v-slot="{ dragging }" class="page" :click-to-open="false">
      <div class="page-head">
        <div>
          <h1>Checklist</h1>
          <p class="lede"><span class="mono">{{ repo.fullPath }}</span><template v-if="active">, V{{ active.version }}R{{ active.release }}, {{ active.ruleCount }} rules.</template></p>
        </div>
        <div v-if="active" class="actions">
          <GhostFileUploadTrigger v-if="canImport" class="btn" data-size="sm">Import a checklist file</GhostFileUploadTrigger>
          <ExportMenu v-if="canExport" :checklist-id="active.id" />
        </div>
      </div>

      <p v-if="dragging" class="notice" role="status">Drop the .ckl or .cklb file to preview what it would change.</p>
      <p v-if="message" class="notice" :class="{ 'error-text': message.tone === 'error' }" role="status">{{ message.text }}</p>

      <section class="panel" aria-label="Rules">
        <div class="row filters">
          <input v-model="typed" class="input grow" type="search" placeholder="Search by rule ID, STIG ID or title" aria-label="Search rules">
          <AppSelect v-model="filters.status" :options="statusOptions" label="Status" placeholder="Any status" />
          <AppSelect v-model="filters.severity" :options="severityOptions" label="Category" placeholder="Any category" />
          <AppSelect v-model="filters.review" :options="reviewOptions" label="Review state" placeholder="Any review state" />
          <GhostButton class="btn" :aria-pressed="filters.proposed === '1'" @click="filters.proposed = filters.proposed ? '' : '1'">Has a scan proposal</GhostButton>
          <GhostButton class="btn" :aria-pressed="filters.regression === 'true'" @click="filters.regression = filters.regression ? '' : 'true'">Regressions</GhostButton>
          <GhostButton v-if="filters.dueMonth" class="btn" aria-pressed="true" @click="filters.dueMonth = ''">Re-check due in {{ monthName(filters.dueMonth) }}</GhostButton>
          <GhostButton v-if="filtered" class="btn" @click="clear">Clear</GhostButton>
        </div>
        <div v-if="chosen.size" class="row chosen" role="status">
          <span>{{ chosen.size }} {{ chosen.size === 1 ? 'rule' : 'rules' }} selected</span>
          <GhostButton class="btn" data-size="sm" data-variant="primary" :loading="scanBusy" @click="scanChosen">Scan selected</GhostButton>
          <GhostButton class="btn" data-size="sm" @click="chosen = new Set()">Clear the selection</GhostButton>
        </div>
        <p class="muted count" aria-live="polite">{{ pending ? 'Loading…' : `${items.length} ${items.length === 1 ? 'rule' : 'rules'}` }}</p>
        <div class="scroll">
          <!-- The roles are written out because the rows become a grid on a phone, which would otherwise drop the table semantics. -->
          <table class="plain rules" role="table">
            <thead role="rowgroup"><tr role="row"><th role="columnheader">Rule</th><th role="columnheader">Requirement</th><th role="columnheader">Status</th><th role="columnheader">Scan proposes</th><th role="columnheader">Review</th></tr></thead>
            <tbody role="rowgroup">
              <tr v-for="i in items" :key="i.id" role="row">
                <td role="cell" class="c-rule">
                  <div class="rule">
                    <GhostCheckbox v-if="canScan" :model-value="chosen.has(i.groupId)" :aria-label="`Select ${i.groupId} for a scan`" @update:model-value="(v) => choose(i.groupId, v === true)" />
                    <NuxtLink :to="`${base}/checklist/${i.groupId}`" class="mono">{{ i.groupId }}</NuxtLink>
                    <CatBadge :severity="i.severity" />
                  </div>
                </td>
                <td role="cell" class="c-title">{{ i.title }}<span class="muted stig mono">{{ i.stigId }}</span></td>
                <td role="cell" class="c-status"><StatusChip :status="i.status" /></td>
                <td role="cell" class="c-proposal">
                  <template v-if="i.proposal"><StatusChip :status="i.proposal.status" /><span class="muted due">{{ CONFIDENCE_LABEL[i.proposal.confidence] }}{{ i.proposal.flags.needsCloserLook ? ', needs a closer look' : '' }}</span><span v-if="i.proposal.regression" class="tag" data-tone="warn">Was Not a finding</span></template>
                  <span v-else-if="i.needsDecision" class="tag" data-tone="warn">Needs your decision</span>
                </td>
                <td role="cell" class="review c-review">
                  <span v-if="i.reviewState === 'overdue'" class="tag" data-tone="warn">Review overdue</span>
                  <span v-else-if="i.reviewState === 'due_soon'" class="tag">Due soon</span>
                  <span v-else-if="i.needsRereview" class="tag" data-tone="warn">{{ i.rereviewReason === 'rule_changed' ? 'Rule changed' : 'Needs another look' }}</span>
                  <span v-if="i.reviewDueAt && i.status === 'not_a_finding'" class="muted due">{{ day(i.reviewDueAt) }}</span>
                </td>
              </tr>
              <tr v-if="!pending && items.length === 0" role="row"><td role="cell" colspan="5" class="muted c-title">{{ filtered ? 'No rules match these filters.' : 'This checklist has no rules.' }}</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <ConfirmDialog v-model:open="previewOpen" :title="`Import from ${preview?.fileName ?? 'file'}`" :confirm-label="`Import ${picked.size} ${picked.size === 1 ? 'answer' : 'answers'}`" :busy="busy" @confirm="apply">
        <template v-if="preview">
          <p v-if="preview.versionMismatch" class="notice">This file is for V{{ preview.version }}R{{ preview.release }}; the checklist is on V{{ active?.version }}R{{ active?.release }}. Rules are matched by rule ID.</p>
          <p v-if="preview.unmatched.length" class="muted">{{ preview.unmatched.length }} rules in the file are not in this checklist and will be left out: <span class="mono">{{ preview.unmatched.slice(0, 12).join(', ') }}</span><template v-if="preview.unmatched.length > 12"> and more</template>.</p>
          <p v-if="preview.changes.length === 0">Nothing in the file differs from the checklist.</p>
          <ul v-else class="changes">
            <li v-for="c in preview.changes" :key="c.groupId">
              <label>
                <GhostCheckbox :model-value="picked.has(c.groupId)" @update:model-value="(v) => toggle(c.groupId, v === true)" />
                <span class="mono">{{ c.groupId }}</span>
                <StatusChip :status="c.from.status" /><span aria-hidden="true">to</span><StatusChip :status="c.to.status" />
              </label>
              <span class="muted">{{ c.title }}</span>
            </li>
          </ul>
        </template>
      </ConfirmDialog>
    </GhostFileUploadDropzone>
  </GhostFileUpload>
</template>

<style scoped>
.page[data-state='dragging'] { outline: 2px dashed var(--astra-accent); outline-offset: 8px; }
.filters { margin-bottom: 8px; }
.filters .input { flex: 1 1 260px; min-width: 0; }
.count { margin: 4px 0 8px; font-size: 13px; }
.chosen { align-items: center; margin-bottom: 8px; }
.c-proposal .tag { margin-left: 0; }
.scroll { overflow-x: auto; }
.rule { white-space: nowrap; display: flex; gap: 8px; align-items: center; }
.stig { display: block; font-size: 12px; margin-top: 2px; }
.review { white-space: nowrap; }
.due { display: block; font-size: 12px; margin-top: 2px; }
/* On a phone each rule is two lines: its ID, category and status, then the requirement. */
@media (max-width: 640px) {
  .rules, .rules tbody { display: block; }
  .rules thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .rules tbody tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 10px; padding: 10px 0; border-bottom: 1px solid var(--astra-line); }
  .rules tbody td { display: block; padding: 0; border: 0; }
  .rules .c-rule { grid-area: 1 / 1; }
  .rules .c-status { grid-area: 1 / 2; align-self: center; }
  .rules .c-title { grid-area: 2 / 1 / auto / -1; }
  .rules .c-review { grid-area: 3 / 1 / auto / -1; }
  .rules .c-review:empty, .rules .c-proposal:empty { display: none; }
  .rules .c-proposal { grid-area: 4 / 1 / auto / -1; }
  .rules .c-proposal::before { content: 'Scan proposes '; color: var(--astra-muted); font-size: 12px; }
  .rules .due { display: inline; margin-left: 6px; }
}
.changes { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; max-height: 50vh; overflow: auto; }
.changes label { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; cursor: pointer; }
.changes li > .muted { display: block; margin-left: 26px; font-size: 13px; }
</style>

<script setup lang="ts">
import type { PoamPlan } from '@astra/core'
import type { Severity, Status } from '@astra/core'
import { DECISION_ERROR_TEXT, type DecisionError } from '@astra/core/browser'
import { CAT_LABEL, SEVERITIES, STATUS_LABEL } from '~/utils/labels'
import { describeEvent } from '~/utils/events'
import type { Proposal } from '~/utils/scans'
import { draftChoice, relatedFixes, type FixSummary } from '~/utils/fixes'

const { repo, repoId, active, base, canRead, canDecide, canScan, canFix } = await useRepoChecklist()
const route = useRoute()
const groupId = String(route.params.groupId)
useHead({ title: `${groupId} ${repo.value.fullPath}` })
if (!canRead || !active.value) await navigateTo(base, { replace: true })
const api = useApi()
const fetcher = useRequestFetch()

interface Evidence { id: string; kind: string; path: string | null; startLine: number | null; endLine: number | null; commitSha: string | null; quote: string | null; url: string | null; note: string | null; fileName: string | null; createdAt: string }
interface Detail {
  id: string; groupId: string; stigId: string; title: string; severity: Severity; benchmarkSeverity: Severity; status: Status
  findingDetails: string; comments: string; severityOverride: Severity | null; overrideJustification: string
  needsRereview: boolean; rereviewReason: string | null; reviewDueAt: string | null; reviewedAt: string | null; reviewedByName: string | null
  reviewIntervalDays: number | null; defaultReviewIntervalDays: number | null; reviewState: string; version: number
  rule: { ruleId: string; discussion: string; checkText: string; fixText: string; ccis: string[] }
  needsDecision: boolean; decisionReason: string; decisionSource: string | null; plan: PoamPlan | null; proposal: Proposal | null
  evidence: Evidence[]
  events: { id: string; kind: string; payload: unknown; actor: string; actorName: string | null; at: string }[]
}
const { data: order } = await useAsyncData(`order-${active.value?.id}`, () =>
  active.value ? fetcher<{ id: string; groupId: string }[]>(`/api/checklists/${active.value.id}/items`) : Promise.resolve([]), { default: () => [] })
const index = computed(() => order.value.findIndex((i) => i.groupId === groupId))
const itemId = computed(() => order.value[index.value]?.id)
if (active.value && !itemId.value) throw createError({ statusCode: 404, statusMessage: 'That rule is not in this checklist.', fatal: true })
const prev = computed(() => order.value[index.value - 1]?.groupId)
const next = computed(() => order.value[index.value + 1]?.groupId)
const { data: item, refresh } = await useAsyncData(`item-${itemId.value}`, () => fetcher<Detail>(`/api/items/${itemId.value}`))

// Fixes for this rule, so a drafted or opened solution is not missed. They load beside the form and never touch it.
const { data: fixData, refresh: refreshFixes } = await useFetch<{ fixes: FixSummary[] }>('/api/fixes', { query: { repositoryId: repoId, groupId }, key: `fixes-${repoId}-${groupId}`, default: () => ({ fixes: [] }) })
const related = computed(() => (item.value ? relatedFixes(fixData.value.fixes, item.value) : []))
const drafting = computed(() => draftChoice(fixData.value.fixes))
const reloadFixes = useBatched(() => refreshFixes())
useLive(['fix.changed'], (e) => {
  if (e.type === 'resync' || ('repositoryId' in e && e.repositoryId === repoId)) reloadFixes()
})

const form = reactive({ status: 'not_reviewed' as Status, findingDetails: '', comments: '', severityOverride: '' as Severity | '', overrideJustification: '', interval: 'default' })
function fill() {
  const i = item.value
  if (!i) return
  Object.assign(form, {
    status: i.status, findingDetails: i.findingDetails, comments: i.comments, severityOverride: i.severityOverride ?? '', overrideJustification: i.overrideJustification,
    interval: i.reviewIntervalDays === null ? 'default' : String(i.reviewIntervalDays),
  })
}
fill()

// Someone else's change arrives live. It is shown at once unless this form has unsaved edits, which are never overwritten silently.
const dirty = computed(() => {
  const i = item.value
  return !!i && (form.status !== i.status || form.findingDetails !== i.findingDetails || form.comments !== i.comments
    || (form.severityOverride || null) !== i.severityOverride || (form.severityOverride ? form.overrideJustification !== i.overrideJustification : false))
})
const changedElsewhere = ref(false)
async function takeTheirs() {
  await refresh()
  fill()
  changedElsewhere.value = false
  errors.value = []
}
const onLive = useBatched(async () => {
  if (saving.value) return
  if (dirty.value) changedElsewhere.value = true
  else await takeTheirs()
})
useLive(['item.changed', 'checklist.changed', 'proposal.changed'], (e) => {
  if (e.type === 'resync' || e.type === 'checklist.changed') return onLive()
  if (e.type === 'proposal.changed' && e.checklistId === active.value?.id && e.groupId === groupId) return onLive()
  if (e.type === 'item.changed' && e.checklistId === active.value?.id && e.groupId === groupId && e.version !== item.value?.version) onLive()
})
const statusChoices: Status[] = ['open', 'not_a_finding', 'not_applicable', 'not_reviewed']
const defaultDays = computed(() => item.value?.defaultReviewIntervalDays ?? null)
const intervalOptions = computed(() => [
  { value: 'default', label: defaultDays.value ? `Default (${defaultDays.value} days)` : 'Default (no re-review)' },
  ...[30, 60, 90, 180, 365].map((d) => ({ value: String(d), label: `${d} days` })),
])
const overrideOptions = computed(() => [
  { value: '', label: `As published (${item.value ? CAT_LABEL[item.value.benchmarkSeverity] : ''})` },
  ...SEVERITIES.filter((s) => s !== item.value?.benchmarkSeverity).map((s) => ({ value: s, label: CAT_LABEL[s] })),
])
const dueOn = computed(() => {
  const days = form.interval === 'default' ? defaultDays.value : Number(form.interval)
  return days ? new Date(Date.now() + days * 86_400_000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null
})

// A blocker outside the team, raised by a person. It feeds the leadership report.
const blocked = computed(() => !!item.value?.needsDecision && item.value.decisionSource === 'person')
const leadReason = ref('')
const leadBusy = ref(false)
const leadError = ref('')
async function tagForLeadership(on: boolean) {
  leadBusy.value = true
  leadError.value = ''
  try {
    await api(`/api/items/${item.value?.id}/decision-flag`, { method: 'PUT', body: { needsDecision: on, reason: leadReason.value } })
    leadReason.value = ''
    await takeTheirs()
  } catch (e) { leadError.value = errorText(e) } finally { leadBusy.value = false }
}

const saving = ref(false)
const errors = ref<string[]>([])
const saved = ref('')
async function save() {
  if (!item.value) return
  saving.value = true
  errors.value = []
  saved.value = ''
  try {
    await api(`/api/items/${item.value.id}/decision`, {
      method: 'PUT',
      body: {
        status: form.status, findingDetails: form.findingDetails, comments: form.comments,
        severityOverride: form.severityOverride || null, overrideJustification: form.overrideJustification,
        ...(form.status === 'not_a_finding' && form.interval !== 'default' ? { reviewIntervalDays: Number(form.interval) } : {}),
        expectedVersion: item.value.version,
      },
    })
    await refresh()
    fill()
    saved.value = `Saved as ${STATUS_LABEL[form.status]}.`
  } catch (e) {
    const codes = (e as { data?: { data?: { errors?: DecisionError[] } } }).data?.data?.errors
    if ((e as { statusCode?: number }).statusCode === 409) changedElsewhere.value = true
    errors.value = codes?.length ? codes.map((c) => DECISION_ERROR_TEXT[c]) : [errorText(e)]
  } finally {
    saving.value = false
  }
}

// A scan of just this rule. The result comes back as a proposal on this page.
const scanBusy = ref(false)
const scanError = ref('')
async function scanThis() {
  scanBusy.value = true
  scanError.value = ''
  try {
    const { id } = await api<{ id: string }>('/api/scans', { method: 'POST', body: { repositoryId: repoId, scope: [groupId] } })
    await navigateTo(`${base}/scans/${id}`)
  } catch (e) {
    scanError.value = errorText(e)
  } finally {
    scanBusy.value = false
  }
}

// A fix is drafted for an accepted finding, and read on its own page before anything reaches the repository.
const fixBusy = ref(false)
async function draftFix() {
  fixBusy.value = true
  scanError.value = ''
  try {
    const { id } = await api<{ id: string }>('/api/fixes', { method: 'POST', body: { repositoryId: repoId, groupIds: [groupId] } })
    await navigateTo(`${base}/fixes/${id}`)
  } catch (e) {
    scanError.value = errorText(e)
  } finally {
    fixBusy.value = false
  }
}

const ev = reactive({ kind: 'link', url: '', note: '' })
const evFiles = ref<File[]>([])
const evBusy = ref(false)
const evError = ref('')
async function addEvidence(file?: File) {
  if (!item.value) return
  evBusy.value = true
  evError.value = ''
  try {
    if (file) {
      const body = new FormData()
      body.append('file', file)
      if (ev.note.trim()) body.append('note', ev.note.trim())
      await api(`/api/items/${item.value.id}/evidence`, { method: 'POST', body })
    } else {
      const body = ev.kind === 'link' ? { kind: 'link', url: ev.url.trim(), ...(ev.note.trim() ? { note: ev.note.trim() } : {}) } : { kind: 'note', note: ev.note.trim() }
      await api(`/api/items/${item.value.id}/evidence`, { method: 'POST', body })
    }
    ev.url = ''
    ev.note = ''
    await refresh()
  } catch (e) {
    evError.value = errorText(e)
  } finally {
    evFiles.value = []
    evBusy.value = false
  }
}
const removing = ref<Evidence | null>(null)
const removeOpen = computed({ get: () => removing.value !== null, set: (v) => { if (!v) removing.value = null } })
const removeError = ref('')
const nameOf = (e: Evidence) => (e.kind === 'file' ? e.fileName : e.kind === 'link' ? e.url : e.note?.slice(0, 80)) ?? 'this evidence'
async function removeEvidence() {
  if (!removing.value) return
  evBusy.value = true
  removeError.value = ''
  try {
    await api(`/api/evidence/${removing.value.id}`, { method: 'DELETE' })
    removing.value = null
    await refresh()
  } catch (e) {
    removeError.value = errorText(e)
  } finally {
    evBusy.value = false
  }
}
const stigTab = ref('discussion')
const when = (d: string) => new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const history = computed(() => [...(item.value?.events ?? [])].reverse())
</script>

<template>
  <div v-if="item">
    <nav class="crumbs muted" aria-label="Breadcrumb">
      <NuxtLink :to="`${base}/checklist`">Checklist</NuxtLink> / {{ CAT_LABEL[item.severity] }} / <span class="mono">{{ item.groupId }}</span>
    </nav>
    <div class="page-head">
      <div>
        <p class="ids">
          <CatBadge :severity="item.severity" />
          <span class="mono">{{ item.groupId }}</span>
          <span class="mono muted">{{ item.rule.ruleId }}</span>
          <span class="mono muted">{{ item.stigId }}</span>
          <span v-for="c in item.rule.ccis" :key="c" class="mono muted">{{ c }}</span>
          <StatusChip :status="item.status" />
        </p>
        <h1>{{ item.title }}</h1>
      </div>
      <div class="actions">
        <NuxtLink v-if="prev" class="btn" :to="`${base}/checklist/${prev}`">Previous</NuxtLink>
        <NuxtLink v-if="next" class="btn" :to="`${base}/checklist/${next}`">Next rule</NuxtLink>
      </div>
    </div>

    <RunningNow :repo-id="repoId" :group-id="groupId" />

    <p v-if="item.needsRereview" class="notice" role="status">
      {{ item.rereviewReason === 'rule_changed' ? 'The STIG text changed since this was answered.' : item.rereviewReason === 'review_due' ? 'This manual answer is due for review.' : 'Flagged for another look.' }}
      Saving clears the flag.
    </p>

    <div v-if="changedElsewhere" class="notice elsewhere" role="status">
      <p>Someone else changed this rule. Your text is kept; load their change before saving.</p>
      <GhostButton class="btn" data-size="sm" @click="takeTheirs">Show their change</GhostButton>
    </div>

    <div class="cols">
      <section class="panel says" aria-labelledby="says-h">
        <h2 id="says-h" class="visually-hidden">STIG text</h2>
        <GhostTabs v-model="stigTab">
          <GhostTabsList class="tabs" aria-label="STIG text">
            <GhostTabsTrigger value="discussion" class="tab">Discussion</GhostTabsTrigger>
            <GhostTabsTrigger value="check" class="tab">Check</GhostTabsTrigger>
            <GhostTabsTrigger value="fix" class="tab">Fix</GhostTabsTrigger>
          </GhostTabsList>
          <GhostTabsContent value="discussion"><p class="stig-text">{{ item.rule.discussion }}</p></GhostTabsContent>
          <GhostTabsContent value="check"><p class="stig-text">{{ item.rule.checkText }}</p></GhostTabsContent>
          <GhostTabsContent value="fix"><p class="stig-text">{{ item.rule.fixText }}</p></GhostTabsContent>
        </GhostTabs>
      </section>

      <div class="main">
        <RelatedFixes v-if="related.length" :fixes="related" :base="base" />
        <section class="panel" aria-labelledby="found-h">
          <div class="found-head">
            <h2 id="found-h">Scan result</h2>
            <div class="actions">
              <GhostButton v-if="canFix && item.status === 'open' && repo.codeHostId && drafting !== 'none'" class="btn" :data-variant="drafting === 'first' ? 'primary' : undefined" data-size="sm" :loading="fixBusy" @click="draftFix">{{ drafting === 'first' ? 'Draft a fix' : 'Draft another fix' }}</GhostButton>
              <GhostButton v-if="canScan" class="btn" data-size="sm" :loading="scanBusy" @click="scanThis">Scan this rule</GhostButton>
            </div>
          </div>
          <p v-if="scanError" class="error-text" role="alert">{{ scanError }}</p>
          <p v-if="item.needsDecision && item.decisionSource !== 'person'" class="notice" role="status">
            <strong>This CAT I rule needs your decision.</strong> {{ item.decisionReason }}
          </p>
          <LazyWhatChanged v-if="item.proposal?.regression" :regression="item.proposal.regression" class="changed" />
          <ProposalCard v-if="item.proposal" :proposal="item.proposal" :can-decide="canDecide" @changed="takeTheirs" />
          <p v-else-if="!item.needsDecision || item.decisionSource === 'person'" class="muted">No proposal waiting.</p>
        </section>

        <form class="panel stack" aria-labelledby="decision-h" @submit.prevent="save">
          <h2 id="decision-h">Decision</h2>
          <p v-if="!canDecide" class="muted">Read only. A reviewer or team lead sets statuses.</p>
          <GhostSegmentedControl v-model="form.status" aria-label="Status" class="choices" :disabled="!canDecide">
            <GhostSegmentedControlItem v-for="s in statusChoices" :key="s" :value="s" class="btn" :disabled="!canDecide"><StatusChip :status="s" /></GhostSegmentedControlItem>
          </GhostSegmentedControl>
          <GhostField class="field">
            <GhostFieldLabel>Finding details</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostTextarea v-bind="f" v-model="form.findingDetails" class="textarea" :rows="5" :readonly="!canDecide" /></GhostFieldControl>
          </GhostField>
          <GhostField class="field">
            <GhostFieldLabel>Comments</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostTextarea v-bind="f" v-model="form.comments" class="textarea" :rows="3" :readonly="!canDecide" /></GhostFieldControl>
          </GhostField>
          <div v-if="form.status === 'not_a_finding'" class="field">
            <span class="label">Review again after</span>
            <div class="row">
              <AppSelect v-model="form.interval" :options="intervalOptions" label="Re-review interval" :disabled="!canDecide" />
              <span class="muted">{{ dueOn ? `Due ${dueOn}` : 'No re-review' }}</span>
            </div>
          </div>
          <div class="field">
            <span class="label">Severity</span>
            <div class="row"><AppSelect v-model="form.severityOverride" :options="overrideOptions" :placeholder="overrideOptions[0]!.label" label="Severity" :disabled="!canDecide" /></div>
          </div>
          <GhostField v-if="form.severityOverride" class="field">
            <GhostFieldLabel>Why the severity is different</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostTextarea v-bind="f" v-model="form.overrideJustification" class="textarea" :rows="2" /></GhostFieldControl>
          </GhostField>
          <ul v-if="errors.length" class="error-text errors" role="alert"><li v-for="e in errors" :key="e">{{ e }}</li></ul>
          <p v-if="saved" class="muted" role="status">{{ saved }}</p>
          <div v-if="canDecide" class="actions">
            <GhostButton type="submit" class="btn" data-variant="primary" :loading="saving">Save decision</GhostButton>
          </div>
        </form>
      </div>

      <div class="side">
        <LazyPlanPanel v-if="item.status === 'open'" :key="item.id" :item-id="item.id" :plan="item.plan" :can-decide="canDecide" @saved="takeTheirs" />

        <section class="panel stack" aria-labelledby="lead-h">
          <h2 id="lead-h">Leadership decision</h2>
          <p v-if="blocked" class="notice" role="status"><strong>Tagged.</strong> {{ item.decisionReason }}</p>
          <p v-else class="muted">Tag a rule the team cannot settle alone. It shows in the report with your reason.</p>
          <template v-if="canDecide">
            <div v-if="!blocked" class="field">
              <label for="lead-reason">What needs deciding</label>
              <input id="lead-reason" v-model="leadReason" class="input" maxlength="500">
            </div>
            <p v-if="leadError" class="error-text" role="alert">{{ leadError }}</p>
            <div class="actions">
              <GhostButton v-if="!blocked" class="btn" :loading="leadBusy" :disabled="!leadReason.trim()" @click="tagForLeadership(true)">Tag for leadership</GhostButton>
              <GhostButton v-else class="btn" :loading="leadBusy" @click="tagForLeadership(false)">Remove the tag</GhostButton>
            </div>
          </template>
        </section>

        <section class="panel" aria-labelledby="ev-h">
          <h2 id="ev-h">Evidence</h2>
          <p v-if="item.evidence.length === 0" class="muted">Nothing attached.</p>
          <ul v-else class="evidence">
            <li v-for="e in item.evidence" :key="e.id">
              <a v-if="e.kind === 'link' && e.url" :href="e.url" target="_blank" rel="noopener noreferrer">{{ e.url }}</a>
              <a v-else-if="e.kind === 'file'" :href="`/api/evidence/${e.id}/file`" download>{{ e.fileName }}</a>
              <span v-else-if="e.kind === 'code'" class="mono">{{ e.path }}:{{ e.startLine }}-{{ e.endLine }}</span>
              <span v-if="e.note" class="note">{{ e.note }}</span>
              <span class="muted when">
                {{ when(e.createdAt) }}
                <GhostButton v-if="canDecide && e.kind !== 'code'" class="btn remove" data-size="sm" :aria-label="`Remove ${nameOf(e)}`" @click="removeError = ''; removing = e">Remove</GhostButton>
              </span>
            </li>
          </ul>
          <ConfirmDialog v-model:open="removeOpen" title="Remove this evidence?" confirm-label="Remove evidence" :busy="evBusy" @confirm="removeEvidence">
            <p v-if="removing" class="named">{{ nameOf(removing) }}</p>
            <p>{{ removing?.kind === 'file' ? 'The file is deleted from ASTRA and cannot be brought back.' : 'It cannot be brought back.' }} The history keeps a line saying it was removed.</p>
            <p v-if="removeError" class="error-text" role="alert">{{ removeError }}</p>
          </ConfirmDialog>
          <form v-if="canDecide" class="stack add" @submit.prevent="addEvidence()">
            <GhostSegmentedControl v-model="ev.kind" aria-label="Kind of evidence" class="choices">
              <GhostSegmentedControlItem value="link" class="btn" data-size="sm">Link</GhostSegmentedControlItem>
              <GhostSegmentedControlItem value="note" class="btn" data-size="sm">Note</GhostSegmentedControlItem>
              <GhostSegmentedControlItem value="file" class="btn" data-size="sm">File</GhostSegmentedControlItem>
            </GhostSegmentedControl>
            <input v-if="ev.kind === 'link'" v-model="ev.url" class="input" type="url" required placeholder="https://" aria-label="Link">
            <GhostTextarea v-model="ev.note" class="textarea" :rows="2" :required="ev.kind === 'note'" :placeholder="ev.kind === 'note' ? 'What was checked and by whom' : 'Note (optional)'" aria-label="Note" />
            <GhostFileUpload v-if="ev.kind === 'file'" :model-value="evFiles" :max-files="1" :max-file-size="10 * 1024 * 1024" :disabled="evBusy" @update:model-value="(f) => addEvidence(f[0])" @reject="evError = 'Choose one file of up to 10 MB.'">
              <GhostFileUploadTrigger class="btn">Choose a file (up to 10 MB)</GhostFileUploadTrigger>
            </GhostFileUpload>
            <div v-else><GhostButton type="submit" class="btn" :loading="evBusy">Attach evidence</GhostButton></div>
            <p v-if="evError" class="error-text" role="alert">{{ evError }}</p>
          </form>
        </section>

        <section class="panel" aria-labelledby="hist-h">
          <h2 id="hist-h">History</h2>
          <p v-if="history.length === 0" class="muted">Nothing yet.</p>
          <ol v-else class="history">
            <li v-for="h in history" :key="h.id"><span>{{ describeEvent(h) }}</span><span class="muted when">{{ when(h.at) }}</span></li>
          </ol>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.changed { margin-bottom: 16px; }
.found-head { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.found-head h2 { margin: 0; }
.elsewhere { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; }
.ids { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; margin-bottom: 8px; }
.cols { display: grid; grid-template-columns: minmax(260px, 5fr) minmax(320px, 7fr) minmax(240px, 4fr); gap: 20px; align-items: start; }
.cols .panel + .panel { margin-top: 20px; }
.tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--astra-line); margin: -4px 0 14px; }
.tab { padding: 7px 10px; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; background: none; color: var(--astra-muted); font: inherit; font-weight: 500; cursor: pointer; }
.tab:hover { color: var(--astra-text); }
.tab[aria-selected='true'] { color: var(--astra-text); border-bottom-color: var(--astra-accent); }
@media (pointer: coarse) { .tab { min-height: 44px; min-width: 44px; } }
.page-head h1 { font-size: 20px; line-height: 1.3; max-width: 64ch; }
.history { border-left: 1px solid var(--astra-line-strong); margin-left: 4px !important; padding-left: 14px !important; }
.history li { position: relative; }
.history li::before { content: ''; position: absolute; left: -18.5px; top: 6px; width: 8px; height: 8px; border-radius: 50%; background: var(--astra-accent); }
.stig-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.choices { display: flex; flex-wrap: wrap; gap: 6px; }
.errors { margin: 0; padding-left: 18px; }
.evidence, .history { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.evidence li, .history li { display: grid; gap: 2px; overflow-wrap: anywhere; }
.when { font-size: 13px; }
.evidence .when { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: center; justify-content: space-between; }
.named { overflow-wrap: anywhere; font-weight: 500; }
.add { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--astra-line); }
@media (max-width: 1180px) { .cols { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } .side { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 20px; } .side .panel + .panel { margin-top: 0; } }
@media (max-width: 760px) { .cols { grid-template-columns: minmax(0, 1fr); } }
</style>

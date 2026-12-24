<script setup lang="ts">
import { CAT_LABEL } from '~/utils/labels'
import type { Severity } from '@astra/core'
import { PHASE_LABEL, SCAN_STATE_LABEL, compact, scanActive, scanProgress, scopeLabel, tokensPerRule, type ScanRow, type SystemProfile } from '~/utils/scans'

const { repo, repoId, active, base, canRead, canScan, canDecide, canFix, canManage } = await useRepoChecklist()
useHead({ title: () => `${repo.value.fullPath} scans` })
if (!canRead) await navigateTo(base, { replace: true })
const api = useApi()
const route = useRoute()
const { when } = useWhen()

interface Options {
  checklistId: string | null; defaultBranch: string; defaultTokenBudget: number; workerCount: number
  models: { profile: string; assess: string; verify: string } | null; ready: boolean; notReadyReason: string | null
  total: number; scannable: number
  rules: { groupId: string; stigId: string; title: string; severity: Severity; family: string; scannable: boolean; evaluated: boolean }[]
  lastCompleted: { id: string; finishedAt: string; commitSha: string | null } | null
}
const scansReq = useFetch<ScanRow[]>('/api/scans', { query: { repositoryId: repoId }, key: `scans-${repoId}`, default: () => [] })
const optionsReq = useFetch<Options>('/api/scans/options', { query: { repositoryId: repoId }, key: `scan-options-${repoId}` })
const profileReq = useFetch<SystemProfile>(`/api/repositories/${repoId}/profile`, { key: `profile-${repoId}` })
await Promise.all([scansReq, optionsReq, profileReq])
const { data: scans, refresh } = scansReq
const { data: options, refresh: refreshOptions } = optionsReq
const { data: profile } = profileReq

const reload = useBatched(() => refresh())
useLive(['scan.progress', 'scan.finished', 'settings.changed', 'checklist.changed'], (e) => {
  if (e.type === 'settings.changed' || e.type === 'checklist.changed') void refreshOptions()
  else if (e.type === 'resync' || ('checklistId' in e && e.checklistId === active.value?.id)) reload()
})

const fromQuery = typeof route.query.rules === 'string' ? route.query.rules.split(',').filter((g) => /^V-\d+$/.test(g)) : []
const form = reactive({ ref: '', scope: fromQuery.length ? 'rules' : 'full', depth: 'standard', budget: options.value?.defaultTokenBudget ?? 0 })
const picked = ref<Set<string>>(new Set(fromQuery))
const search = ref('')
const pickable = computed(() => (options.value?.rules ?? []).filter((r) => r.scannable))
// Rules no person or scan has evaluated: what is left after a scan that covered only part of the checklist.
const unevaluated = computed(() => pickable.value.filter((r) => !r.evaluated))
const onlyUnevaluated = ref(false)
const pool = computed(() => (onlyUnevaluated.value ? unevaluated.value : pickable.value))
const shown = computed(() => {
  const q = search.value.trim().toLowerCase()
  return q ? pool.value.filter((r) => `${r.groupId} ${r.stigId} ${r.title}`.toLowerCase().includes(q)) : pool.value
})
const categories = computed(() => categoryPicks(pool.value, picked.value))
const chosen = computed(() => (form.scope === 'unevaluated' ? unevaluated.value.map((r) => r.groupId) : [...picked.value]))
const shownIds = computed(() => shown.value.map((r) => r.groupId))
const allShown = computed(() => shownIds.value.length > 0 && shownIds.value.every((id) => picked.value.has(id)))
function toggle(groupId: string, on: boolean) {
  const next = new Set(picked.value)
  if (on) next.add(groupId)
  else next.delete(groupId)
  picked.value = next
}

// What the scan is likely to use, from what earlier scans of this repository used for each rule.
const perRule = computed(() => tokensPerRule(scans.value))
const estimate = computed(() => {
  const count = form.scope === 'full' ? (options.value?.scannable ?? 0) : form.scope === 'changed' ? 0 : chosen.value.length
  return perRule.value && count ? { count, tokens: perRule.value * count } : null
})

// The form opens by itself when a link arrives with rules already chosen.
const formOpen = ref(fromQuery.length > 0)
/** What the scan was pointed at. A full commit id is shortened, since the Commit column carries it. */
const branchOf = (s: ScanRow) => (/^[0-9a-f]{40}$/.test(s.ref) ? s.ref.slice(0, 7) : s.ref)
const starting = ref(false)
const error = ref('')
const canStart = computed(() => !!options.value?.ready && (form.scope === 'full' || form.scope === 'changed' || chosen.value.length > 0))
async function start() {
  starting.value = true
  error.value = ''
  try {
    const { id } = await api<{ id: string }>('/api/scans', {
      method: 'POST',
      body: {
        repositoryId: repoId, ...(form.ref.trim() ? { ref: form.ref.trim() } : {}),
        scope: form.scope === 'rules' || form.scope === 'unevaluated' ? chosen.value : form.scope, depth: form.depth, ...(form.budget ? { tokenBudget: Number(form.budget) } : {}),
      },
    })
    await navigateTo(`${base}/scans/${id}`)
  } catch (e) {
    error.value = errorText(e)
  } finally {
    starting.value = false
  }
}

function result(s: ScanRow): string {
  const c = s.counters
  if (s.state === 'running') return c.planned ? `Running, ${c.answered ?? c.assessed ?? 0} of ${c.planned} rules` : 'Running'
  if (s.state === 'completed') return `${c.open ?? 0} open, ${c.notAFinding ?? 0} not a finding, ${c.notApplicable ?? 0} not applicable`
  return SCAN_STATE_LABEL[s.state] ?? s.state
}
const known = computed(() => Object.entries(profile.value?.facts ?? {}).filter(([, f]) => f.value !== 'unknown').length)
const factCount = computed(() => Object.keys(profile.value?.facts ?? {}).length)
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>Scans</h1>
        <p class="lede">A scan proposes a status for each rule. Nothing changes until you accept it.</p>
      </div>
      <GhostDrawer v-if="canScan && options" v-model:open="formOpen" side="end">
        <GhostDrawerTrigger class="btn" data-variant="primary">New scan</GhostDrawerTrigger>
        <GhostDrawerOverlay class="drawer-overlay" />
        <GhostDrawerContent class="drawer">
          <div class="drawer-head">
            <GhostDrawerTitle id="new-h" class="drawer-title">New scan</GhostDrawerTitle>
            <GhostDrawerClose class="btn">Close</GhostDrawerClose>
          </div>
          <GhostDrawerDescription class="visually-hidden">Choose what to scan and start it.</GhostDrawerDescription>
          <form class="stack" aria-labelledby="new-h" @submit.prevent="start">
            <p v-if="!options.ready" class="notice" role="status">{{ options.notReadyReason }}</p>

            <GhostField class="field">
              <GhostFieldLabel>Branch, tag or commit</GhostFieldLabel>
              <GhostFieldControl v-slot="f"><input v-bind="f" v-model="form.ref" class="input mono" :placeholder="options.defaultBranch" autocomplete="off" spellcheck="false"></GhostFieldControl>
            </GhostField>

            <div class="field">
              <span id="scope-l" class="lbl">Scope</span>
              <GhostSegmentedControl v-model="form.scope" aria-labelledby="scope-l" class="choices">
                <GhostSegmentedControlItem value="full" class="btn">Every rule</GhostSegmentedControlItem>
                <GhostSegmentedControlItem value="changed" class="btn" :disabled="!options.lastCompleted">Files changed since the last scan</GhostSegmentedControlItem>
                <GhostSegmentedControlItem value="unevaluated" class="btn" :disabled="!unevaluated.length">Rules not evaluated yet ({{ unevaluated.length }})</GhostSegmentedControlItem>
                <GhostSegmentedControlItem value="rules" class="btn">Selected rules</GhostSegmentedControlItem>
              </GhostSegmentedControl>
              <p v-if="form.scope === 'unevaluated'" class="muted hint">Rules with no status, proposal or scan result yet.</p>
              <p v-if="!options.lastCompleted" class="muted hint">Needs one completed scan first.</p>
              <p v-else class="muted hint">Last scan read<template v-if="options.lastCompleted.commitSha"> commit <span class="mono" :title="options.lastCompleted.commitSha">{{ options.lastCompleted.commitSha.slice(0, 7) }}</span></template> on {{ when(options.lastCompleted.finishedAt) }}.</p>
            </div>

            <fieldset v-if="form.scope === 'rules'" class="picker">
              <legend>{{ picked.size }} of {{ pickable.length }} rules selected</legend>
              <label v-if="unevaluated.length && unevaluated.length < pickable.length" class="only">
                <GhostCheckbox v-model="onlyUnevaluated" />
                <span>Show only the {{ unevaluated.length }} not evaluated yet</span>
              </label>
              <div class="quick" role="group" aria-label="Select a whole category">
                <GhostButton v-for="c in categories" :key="c.severity" type="button" class="btn" data-size="sm" :aria-pressed="c.all" @click="picked = togglePicks(picked, c.ids)">
                  {{ c.all ? 'Remove' : 'All' }} {{ c.label }} ({{ c.ids.length }})
                </GhostButton>
                <GhostButton v-if="shownIds.length" type="button" class="btn" data-size="sm" :aria-pressed="allShown" @click="picked = togglePicks(picked, shownIds)">
                  {{ allShown ? 'Remove' : 'All' }} {{ search.trim() ? 'matching the search' : 'rules' }} ({{ shownIds.length }})
                </GhostButton>
              </div>
              <input v-model="search" class="input" type="search" placeholder="Search by rule ID, STIG ID or title" aria-label="Search rules to scan">
              <ul>
                <li v-for="r in shown" :key="r.groupId">
                  <label>
                    <GhostCheckbox :model-value="picked.has(r.groupId)" @update:model-value="(v) => toggle(r.groupId, v === true)" />
                    <span class="mono">{{ r.groupId }}</span><span class="muted cat">{{ CAT_LABEL[r.severity] }}</span><span class="pick-title">{{ r.title }}</span>
                  </label>
                </li>
                <li v-if="shown.length === 0" class="muted">No scannable rule matches.</li>
              </ul>
              <GhostButton v-if="picked.size" class="btn" data-size="sm" @click="picked = new Set()">Clear the selection</GhostButton>
            </fieldset>

            <div class="field">
              <span id="depth-l" class="lbl">Depth</span>
              <GhostSegmentedControl v-model="form.depth" aria-labelledby="depth-l" class="choices">
                <GhostSegmentedControlItem value="standard" class="btn">Standard</GhostSegmentedControlItem>
                <GhostSegmentedControlItem value="deep" class="btn">Deep (second review)</GhostSegmentedControlItem>
              </GhostSegmentedControl>
            </div>

            <GhostField class="field">
              <GhostFieldLabel>Token limit</GhostFieldLabel>
              <GhostFieldControl v-slot="f"><input v-bind="f" v-model.number="form.budget" class="input" type="number" min="10000" step="10000" inputmode="numeric"></GhostFieldControl>
              <p class="muted hint">Cached input counts a quarter toward the limit.</p>
              <p v-if="estimate" class="muted hint" :data-over="estimate.tokens > form.budget">
                Earlier scans here used about {{ compact(perRule ?? 0) }} tokens a rule, so {{ estimate.count }} {{ estimate.count === 1 ? 'rule needs' : 'rules need' }} about {{ compact(estimate.tokens) }}.
                <template v-if="estimate.tokens > form.budget">That is more than this limit. The scan will stop when it reaches it, and the rest can be finished later with "Rules not evaluated yet".</template>
              </p>
            </GhostField>

            <div class="profile">
              <h3>System profile</h3>
              <p class="muted">{{ profile?.notes ? profile.notes.slice(0, 220) + (profile.notes.length > 220 ? '…' : '') : 'Not described yet. The first scan fills it in.' }}</p>
              <p class="muted">{{ known }} of {{ factCount }} questions answered.</p>
              <NuxtLink :to="`${base}/profile`">{{ canDecide ? 'Edit the profile' : 'See the profile' }}</NuxtLink>
            </div>

            <p v-if="options.models" class="muted sends">
              Code from this repository is sent to <strong>{{ options.models.assess }}</strong><template v-if="options.models.verify !== options.models.assess">, and to <strong>{{ options.models.verify }}</strong> for the second review</template>.
              {{ options.scannable }} of {{ options.total }} rules can be checked from code and configuration. The other {{ options.total - options.scannable }} need your evidence.
            </p>
            <p v-if="error" class="error-text" role="alert">{{ error }}</p>
            <div class="actions"><GhostButton type="submit" class="btn" data-variant="primary" :loading="starting" :disabled="!canStart">Start scan</GhostButton></div>
          </form>
        </GhostDrawerContent>
      </GhostDrawer>
    </div>

    <div class="layout">
      <section class="panel" aria-labelledby="history-h">
        <h2 id="history-h">History</h2>
        <p v-if="scans.length === 0" class="muted">No scans yet.{{ canScan ? ' Start the first one with New scan.' : '' }}</p>
        <div v-else class="table-scroll">
          <table class="plain">
            <thead><tr><th>Started</th><th>Started by</th><th>Branch</th><th>Commit</th><th>Scope</th><th>Model</th><th class="right">Tokens</th><th>Result</th></tr></thead>
            <tbody>
              <tr v-for="s in scans" :key="s.id">
                <td class="nowrap"><NuxtLink :to="`${base}/scans/${s.id}`">{{ when(s.createdAt) }}</NuxtLink></td>
                <td>{{ startedBy(s) }}</td>
                <td class="mono ref" :title="s.ref">{{ branchOf(s) }}</td>
                <td class="mono"><span v-if="s.commitSha" :title="s.commitSha">{{ s.commitSha.slice(0, 7) }}</span><span v-else class="muted" title="The scan ended before it read a commit">none</span></td>
                <td class="nowrap">{{ scopeLabel(s.scope) }}<span v-if="s.depth === 'deep'" class="tag">Deep</span></td>
                <td class="mono model">{{ s.models.assess ?? '' }}</td>
                <td class="right tokens">{{ compact(s.tokensUsed) }}</td>
                <td>
                  <span class="state" :data-state="s.state">
                    <GhostSpinner v-if="scanActive(s.state)" class="spin" label="In progress" />
                    <span v-else class="mark" aria-hidden="true" />
                    {{ result(s) }}
                  </span>
                  <template v-if="s.state === 'running'">
                    <GhostProgress v-if="scanProgress(s.counters) !== null" class="row-meter" label="Rules answered" :value="scanProgress(s.counters) ?? 0" :max="100" :style="{ '--p': `${scanProgress(s.counters)}%` }" />
                    <span v-if="s.phase && PHASE_LABEL[s.phase]" class="muted phase">{{ PHASE_LABEL[s.phase] }}</span>
                  </template>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <p v-if="!canScan" class="panel muted">Read only. A reviewer or team lead starts scans.</p>
    </div>
    <RepoAutomation class="automation" :repo-id="repoId" :can-manage="canManage" :can-sync="canFix" />
  </div>
</template>

<style scoped>
.layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; }
.layout > .panel + .panel { margin-top: 0; }
.drawer-overlay { position: fixed; inset: 0; z-index: 50; background: color-mix(in srgb, var(--astra-ground) 70%, transparent); }
.drawer { position: fixed; inset-block: 0; right: 0; z-index: 51; box-sizing: border-box; width: min(520px, 100vw); padding: 20px 22px 28px; overflow-y: auto; background: var(--astra-panel-solid); border-left: 1px solid var(--astra-line); }
.drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.drawer-title { margin: 0; font-size: 18px; font-weight: 600; }
.ref { white-space: nowrap; max-width: 22ch; overflow: hidden; text-overflow: ellipsis; }
.nowrap { white-space: nowrap; }
.automation { margin-top: 20px; }
.model { overflow-wrap: anywhere; }
.tokens { font-variant-numeric: tabular-nums; white-space: nowrap; }
.state { display: inline-flex; gap: 6px; align-items: baseline; }
.state .mark { width: 9px; height: 9px; flex: none; border: 1.5px solid var(--astra-nr); border-radius: 2px; }
.state .spin { flex: none; align-self: center; width: 12px; height: 12px; color: var(--astra-accent); }
.row-meter { display: block; height: 4px; min-width: 140px; margin-top: 5px; border-radius: 2px; background: var(--astra-line-strong); overflow: hidden; }
.row-meter::before { content: ''; display: block; height: 100%; width: var(--p, 0%); background: var(--astra-accent); transition: width 0.4s ease; }
.phase { display: block; margin-top: 3px; font-size: var(--astra-text-xs, 12px); }
@media (prefers-reduced-motion: reduce) { .row-meter::before { transition: none; } }
.state[data-state='completed'] .mark { background: var(--astra-naf); border-color: var(--astra-naf); border-radius: 50%; }
.state[data-state='failed'], .state[data-state='budget_exhausted'] { color: var(--astra-open-text); }
.state[data-state='failed'] .mark, .state[data-state='budget_exhausted'] .mark { background: var(--astra-open); border-color: var(--astra-open); }
.lbl { font-weight: 500; }
.choices { display: flex; flex-wrap: wrap; gap: 6px; }
.choices .btn { height: auto; min-height: var(--astra-control-h); white-space: normal; text-align: left; padding-block: 4px; }
.hint { margin: 4px 0 0; font-size: 13px; }
.picker { border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); padding: 10px 12px; margin: 0; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.quick { display: flex; flex-wrap: wrap; gap: 6px; }
.quick .btn[aria-pressed='true'] { border-color: var(--astra-accent); }
.only { display: flex; gap: 8px; align-items: center; cursor: pointer; }
.hint[data-over='true'] { color: var(--astra-open-text); }
.picker legend { padding: 0 6px; font-weight: 500; }
.picker ul { list-style: none; margin: 0; padding: 0; max-height: 280px; overflow: auto; display: grid; gap: 2px; }
.picker label { display: flex; gap: 8px; align-items: baseline; padding: 4px 2px; cursor: pointer; min-height: var(--astra-control-h-sm); }
.picker .cat { font-size: 12px; white-space: nowrap; }
.pick-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.profile { border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); padding: 12px 14px; }
.profile h3 { margin: 0 0 4px; font-size: 15px; }
.profile p { margin: 0 0 6px; }
.sends { margin: 0; }
</style>

<script setup lang="ts">
import { fixNextSteps, fixOpening, fixStateLabel, fixSteps, fixVerdict, fixWorking, outsideCode, type FixView } from '~/utils/fixes'
import { fixLive } from '~/utils/running'

const { repo, base, canRead, canFix } = await useRepoChecklist()
if (!canRead) await navigateTo(base, { replace: true })
const route = useRoute()
const api = useApi()
const id = String(route.params.id)

const { data: fix, refresh, error: loadError } = await useFetch<FixView>(`/api/fixes/${id}`, { key: `fix-${id}` })
if (loadError.value || !fix.value) throw createError({ statusCode: 404, statusMessage: 'That fix was not found.', fatal: true })
useHead({ title: () => `${fix.value!.title}, ${repo.value.fullPath}` })
const f = computed(() => fix.value!)
const reload = useBatched(() => refresh())
useLive(['fix.changed'], (e) => {
  if (e.type === 'resync' || ('fixId' in e && e.fixId === id)) reload()
})
// An opened request may have merged since this page was last looked at.
onMounted(async () => {
  if (f.value.state !== 'pr_open' || fixOpening(f.value)) return
  try {
    fix.value = await api<FixView>(`/api/fixes/${id}/refresh`, { method: 'POST' })
  } catch { /* The code host could not be reached. The page shows what is known. */ }
})

const working = computed(() => fixWorking(f.value.state))
const live = computed(() => fixLive(f.value))
const drafted = computed(() => f.value.state === 'verified' || f.value.state === 'verify_failed')
// A draft that exists but has no finished re-check: the check can be run again without drafting again.
const keptUnchecked = computed(() => f.value.changes.length > 0 && (f.value.state === 'failed' || (f.value.state === 'verify_failed' && !!f.value.error)))
const opened = computed(() => ['pr_open', 'merged', 'closed'].includes(f.value.state) && !fixOpening(f.value))
const Request = computed(() => `${f.value.requestName[0]!.toUpperCase()}${f.value.requestName.slice(1)}`)
const counts = computed(() => ({ added: f.value.changes.reduce((n, c) => n + c.added, 0), removed: f.value.changes.reduce((n, c) => n + c.removed, 0) }))
// How many rules besides the fixed ones the re-check read; fixes checked before the list was kept show none.
const others = computed(() => Math.max(0, (f.value.verify?.checked?.length ?? 0) - f.value.groupIds.length))
// A check from before the rules read were kept: it also counted rules that were not passing to begin with.
const olderCheck = computed(() => !!f.value.verify && !f.value.verify.checked)
const otherChecked = computed(() => (f.value.verify?.worse.length ?? 0) === 0)

const busy = ref('')
const error = ref('')
const guidance = ref('')
const confirmOpen = ref(false)
const confirmDiscard = ref(false)
async function act(what: 'open-pr' | 'redraft' | 'recheck' | 'discard', body: Record<string, unknown> = {}) {
  busy.value = what
  error.value = ''
  try {
    await api(`/api/fixes/${id}/${what}`, { method: 'POST', body })
    if (what === 'redraft') guidance.value = ''
    confirmOpen.value = false
    confirmDiscard.value = false
    await refresh()
  } catch (e) {
    error.value = errorText(e)
    confirmOpen.value = false
    confirmDiscard.value = false
  } finally {
    busy.value = ''
  }
}
// The change as a patch: copied, or saved as a file for `git apply`.
const patchUrl = `/api/fixes/${id}/patch`
const { download, busy: saving, error: saveError } = useDownload()
const copied = ref(false)
async function copyPatch() {
  error.value = ''
  try {
    const text = await $fetch<string>(patchUrl, { responseType: 'text' })
    await navigator.clipboard.writeText(text)
    copied.value = true
    setTimeout(() => { copied.value = false }, 4000)
  } catch {
    error.value = 'The patch could not be copied. Download it instead.'
  }
}
const verdict = computed(() => (fixOpening(f.value) ? null : fixVerdict(f.value)))
// Undecided because code cannot answer the rule, which is not a fault in the change.
const onlyOutside = computed(() => !!f.value.verify?.unconfirmed.length && outsideCode(f.value.verify).length === f.value.verify.unconfirmed.length)
const openIt = () => (f.value.state === 'verify_failed' ? (confirmOpen.value = true) : act('open-pr'))
</script>

<template>
  <div>
    <nav class="crumbs muted" aria-label="Breadcrumb"><NuxtLink :to="`${base}/fixes`">Fixes</NuxtLink> / {{ f.title }}</nav>
    <div class="page-head">
      <div class="head-text">
        <h1>{{ f.title }}</h1>
        <p class="meta">
          <template v-for="r in f.rules" :key="r.groupId"><CatBadge :severity="r.severity" /><NuxtLink class="mono" :to="`${base}/checklist/${r.groupId}`">{{ r.groupId }}</NuxtLink></template>
          <span v-if="!live" class="fix-state" :data-state="f.state"><span class="mark" aria-hidden="true" />{{ fixStateLabel(f) }}</span>
          <span v-if="f.baseSha" class="muted">
            <template v-if="f.branch">Branch <span class="mono">{{ f.branch }}</span> from </template><template v-else>Drafted on {{ f.defaultBranch }} at </template><span class="mono">{{ f.baseSha.slice(0, 7) }}</span>
          </span>
        </p>
      </div>
      <div v-if="canFix && (drafted || working || f.state === 'failed')" class="actions">
        <GhostButton class="btn" :disabled="!!busy" @click="confirmDiscard = true">Discard</GhostButton>
        <GhostButton v-if="drafted" class="btn" data-variant="primary" :loading="busy === 'open-pr'" :disabled="!f.canOpen" :title="f.canOpen ? undefined : 'This connection can only read code'" @click="openIt">Open {{ f.requestName }}</GhostButton>
      </div>
      <div v-else-if="opened && f.prUrl" class="actions">
        <a class="btn" data-variant="primary" :href="f.prUrl" target="_blank" rel="noopener noreferrer">See the {{ f.requestName }}<span class="visually-hidden"> (opens in a new tab)</span></a>
      </div>
    </div>
    <p v-if="error || saveError" class="error-text" role="alert">{{ error || saveError }}</p>

    <section v-if="live" class="panel live-panel" aria-label="Progress">
      <LiveProgress :live="live" size="panel" />
      <LiveSteps v-if="working" :steps="fixSteps(f)" label="Steps" />
      <p class="muted">
        {{ f.state === 'drafting' ? 'The model reads the repository and writes a change.' : f.state === 'verifying' ? 'The change is drafted. The rule, and passing rules that rest on the changed files, are read again on the new code. This can take a few minutes.' : 'Creating the branch and the request on the code host.' }}
        <template v-if="f.state === 'verifying' && f.error"> {{ f.error }}</template>
      </p>
    </section>
    <div v-else-if="keptUnchecked" class="notice recheck" role="status">
      <span><strong>The draft is kept, but its re-check did not finish.</strong> {{ f.state === 'failed' ? 'The work was interrupted by a restart.' : f.error }}</span>
      <GhostButton v-if="canFix" class="btn" :loading="busy === 'recheck'" :disabled="!!busy" @click="act('recheck')">Run the re-check again</GhostButton>
    </div>
    <div v-else-if="f.state === 'failed'" class="notice" role="status">
      <strong>Nothing was drafted.</strong> {{ f.error }}
    </div>
    <p v-else-if="f.state === 'discarded'" class="notice" role="status">This draft was discarded. Nothing was written to the repository.</p>

    <section v-if="verdict" class="panel verdict" :data-tone="verdict.tone" aria-labelledby="verdict-h">
      <h2 id="verdict-h">{{ verdict.title }}</h2>
      <p v-if="verdict.body">{{ verdict.body }}</p>
      <ol><li v-for="(step, i) in verdict.steps" :key="i">{{ step }}</li></ol>
      <p v-if="verdict.after && verdict.tone !== 'bad'" class="muted">After merging: {{ verdict.after }}</p>
    </section>

    <div class="layout">
      <div class="side">
        <section v-if="!verdict" class="panel" aria-labelledby="next-h">
          <h2 id="next-h">What happens to this fix</h2>
          <p v-for="(line, i) in fixNextSteps(f)" :key="i" class="next">{{ line }}</p>
        </section>
        <section v-if="f.summary" class="panel" aria-labelledby="what-h">
          <h2 id="what-h">What changes</h2>
          <p class="summary">{{ f.summary }}</p>
        </section>

        <section v-if="f.verify && !working" class="panel" aria-labelledby="checks-h">
          <h2 id="checks-h">Checks</h2>
          <ul class="checks">
            <li v-for="(c, g) in f.verify.findings" :key="g" :data-ok="c.addressed === 'unsure' ? 'unknown' : c.addressed === 'yes'">
              <span class="mark" aria-hidden="true" />
              <div>
                <strong>{{ c.addressed === 'yes' ? 'Reported problem fixed' : c.addressed === 'no' ? 'Reported problem still there' : 'Not clear that the reported problem is fixed' }}</strong>
                <p class="muted"><span class="mono">{{ g }}</span>: {{ c.reason }}</p>
              </div>
            </li>
            <li :data-ok="onlyOutside ? 'unknown' : f.verify.unconfirmed.length === 0">
              <span class="mark" aria-hidden="true" />
              <div>
                <strong>{{ f.verify.unconfirmed.length === 0 ? 'Rule re-assessed on the changed code' : onlyOutside ? 'Cannot be settled from code alone' : 'The re-assessment did not confirm the fix' }}</strong>
                <p v-if="f.verify.fixed.length" class="muted">{{ f.verify.fixed.join(', ') }} now {{ f.verify.fixed.length === 1 ? 'assesses' : 'assess' }} as Not a finding.</p>
                <p v-if="f.verify.unconfirmed.length && !onlyOutside" class="muted">Still not confirmed: {{ f.verify.unconfirmed.join(', ') }}. Read the change, or ask for another draft.</p>
                <FixCheckReason v-for="g in [...f.verify.fixed, ...f.verify.unconfirmed]" :key="g" :group-id="g" :detail="f.verify.details?.[g]" />
              </div>
            </li>
            <li :data-ok="otherChecked">
              <span class="mark" aria-hidden="true" />
              <div>
                <strong>{{ otherChecked ? 'No passing rule got worse' : olderCheck ? 'Another rule was answered Open' : 'A passing rule now assesses as Open' }}</strong>
                <p class="muted">{{ olderCheck ? (otherChecked ? 'Rules with evidence in the changed files were assessed again.' : `${f.verify.worse.join(', ')} came back Open. This check was made before ASTRA compared with the earlier answer, so the change may not be the cause. Run the re-check again for a fair comparison.`) : otherChecked ? `${others} read again: Not a finding ${others === 1 ? 'rule' : 'rules'} with evidence in the changed files.` : `${f.verify.worse.join(', ')} ${f.verify.worse.length === 1 ? 'was' : 'were'} Not a finding and now ${f.verify.worse.length === 1 ? 'assesses' : 'assess'} as Open on the changed code. Read the reason before opening.` }}</p>
                <FixCheckReason v-for="g in f.verify.worse" :key="g" :group-id="g" :detail="f.verify.details?.[g]" />
              </div>
            </li>
            <li data-ok="unknown">
              <span class="mark" aria-hidden="true" />
              <div>
                <strong>Repository tests</strong>
                <p class="muted">ASTRA does not run your code. Your own checks run when the {{ f.requestName }} opens.</p>
              </div>
            </li>
          </ul>
          <div v-if="canFix && drafted" class="actions recheck-row"><GhostButton class="btn" data-size="sm" :loading="busy === 'recheck'" :disabled="!!busy" @click="act('recheck')">Run the re-check again</GhostButton><span class="muted">Keeps this draft. Uses model tokens.</span></div>
        </section>

        <form v-if="canFix && (drafted || f.state === 'failed')" class="panel stack" aria-labelledby="ask-h" @submit.prevent="act('redraft', { guidance })">
          <h2 id="ask-h">Ask for changes</h2>
          <GhostField class="field">
            <GhostFieldLabel>Tell the model what to do differently</GhostFieldLabel>
            <GhostFieldControl v-slot="c"><textarea v-bind="c" v-model="guidance" class="textarea" rows="4" maxlength="4000" placeholder="For example: use the existing cookie helper instead of setting the flag in place" /></GhostFieldControl>
            <GhostFieldDescription v-if="f.guidance">Last time: {{ f.guidance }}</GhostFieldDescription>
          </GhostField>
          <div class="actions"><GhostButton type="submit" class="btn" :loading="busy === 'redraft'">Redraft the fix</GhostButton></div>
        </form>
      </div>

      <section v-if="f.changes.length" class="panel files" aria-labelledby="files-h">
        <div class="files-head">
          <h2 id="files-h">{{ f.changes.length }} {{ f.changes.length === 1 ? 'file' : 'files' }} changed</h2>
          <span class="muted">{{ counts.added }} {{ counts.added === 1 ? 'line' : 'lines' }} added, {{ counts.removed }} removed</span>
          <div class="actions patch-actions">
            <GhostButton class="btn" data-size="sm" @click="copyPatch">{{ copied ? 'Copied' : 'Copy patch' }}</GhostButton>
            <GhostButton class="btn" data-size="sm" :loading="saving === patchUrl" @click="download(patchUrl)">Download patch</GhostButton>
          </div>
          <span class="visually-hidden" aria-live="polite">{{ copied ? 'The patch is on the clipboard.' : '' }}</span>
        </div>
        <DiffView v-for="c in f.changes" :key="c.path" :file="c" />
      </section>
    </div>

    <LazyConfirmDialog v-if="confirmOpen" v-model:open="confirmOpen" :title="`Open the ${f.requestName} anyway?`" :confirm-label="`Open ${f.requestName}`" :busy="busy === 'open-pr'" @confirm="act('open-pr', { evenIfUnconfirmed: true })">
      {{ onlyOutside ? 'Code alone cannot settle this rule, so the re-check could not confirm the fix.' : 'The re-assessment did not confirm this fix.' }} The {{ f.requestName }} will say so. Open it only if you have read the change and it is right.
    </LazyConfirmDialog>
    <LazyConfirmDialog v-if="confirmDiscard" v-model:open="confirmDiscard" title="Discard this draft?" confirm-label="Discard" :busy="busy === 'discard'" danger @confirm="act('discard')">
      Nothing was written to the repository, so there is nothing to undo there. The draft cannot be brought back.
    </LazyConfirmDialog>
    <span class="visually-hidden" aria-live="polite">{{ Request }} state: {{ fixStateLabel(f) }}</span>
  </div>
</template>

<style scoped>
.head-text { min-width: 0; }
.live-panel { display: grid; gap: 18px; margin-bottom: 16px; }
.verdict { border-left: 4px solid var(--astra-notice-line); }
.verdict[data-tone='good'] { border-left-color: var(--astra-naf); }
.verdict[data-tone='bad'] { border-left-color: var(--astra-open); }
.verdict p { margin: 10px 0 0; max-width: 80ch; }
.verdict ol { margin: 10px 0 0; padding-left: 22px; display: grid; gap: 4px; }
.meta { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; margin: 6px 0 0; }
.layout { display: grid; grid-template-columns: minmax(280px, 0.6fr) minmax(0, 1fr); gap: 20px; align-items: start; margin-top: 16px; }
.layout > .panel, .side > .panel + .panel { margin-top: 0; }
.side { display: grid; gap: 16px; min-width: 0; }
@media (max-width: 1100px) { .layout { grid-template-columns: minmax(0, 1fr); } }
.files { min-width: 0; }
.files-head { display: flex; flex-wrap: wrap; gap: 4px 12px; justify-content: space-between; align-items: baseline; margin-bottom: 10px; }
.files-head h2 { margin: 0; }
.recheck-row { margin-top: 12px; align-items: center; }
.recheck { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; }
.next { margin: 0 0 6px; }
.next:last-child { margin-bottom: 0; }
.patch-actions { margin-left: auto; }
.summary { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.checks { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
.checks li { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px; align-items: baseline; }
.checks p { margin: 2px 0 0; }
.checks .mark { width: 10px; height: 10px; border: 1.5px solid var(--astra-nr); border-radius: 2px; }
.checks [data-ok='true'] .mark { background: var(--astra-naf); border-color: var(--astra-naf); }
.checks [data-ok='false'] .mark { background: var(--astra-open); border-color: var(--astra-open); }
.checks [data-ok='false'] strong { color: var(--astra-open-text); }
</style>

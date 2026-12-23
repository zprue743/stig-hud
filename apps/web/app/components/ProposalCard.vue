<script setup lang="ts">
import { CAT_LABEL, STATUS_LABEL } from '~/utils/labels'
import { CONFIDENCE_LABEL, type Proposal } from '~/utils/scans'

/** What a scan proposes for one rule, with the code it cites and the buttons to accept or turn it down. */
const props = defineProps<{ proposal: Proposal; canDecide: boolean; ruleLink?: string; title?: string }>()
const emit = defineEmits<{ changed: [] }>()
const api = useApi()

const catI = computed(() => props.proposal.severity === 'high' || props.proposal.severityOverride === 'high')
/** Accepting Not a finding on a CAT I rule hides a real problem if it is wrong, so it asks twice. */
const guarded = computed(() => props.proposal.status === 'not_a_finding' && catI.value)
const acceptLabel = computed(() => (guarded.value ? 'Accept Not a finding for a CAT I rule' : `Accept ${STATUS_LABEL[props.proposal.status]}`))

const editing = ref(false)
const details = ref(props.proposal.draftFindingDetails)
watch(() => props.proposal.id, () => { details.value = props.proposal.draftFindingDetails; editing.value = false })
const busy = ref(false)
const error = ref('')
const confirmOpen = ref(false)
const rejectOpen = ref(false)
const reason = ref('')

async function accept(confirmed = false) {
  if (guarded.value && !confirmed) { confirmOpen.value = true; return }
  busy.value = true
  error.value = ''
  try {
    await api(`/api/proposals/${props.proposal.id}/accept`, { method: 'POST', body: { ...(editing.value ? { findingDetails: details.value } : {}), ...(guarded.value ? { confirmCatI: true } : {}) } })
    confirmOpen.value = false
    emit('changed')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
async function reject() {
  busy.value = true
  error.value = ''
  try {
    await api(`/api/proposals/${props.proposal.id}/reject`, { method: 'POST', body: reason.value.trim() ? { reason: reason.value.trim() } : {} })
    rejectOpen.value = false
    emit('changed')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <article class="proposal" :aria-label="`Scan proposal for ${proposal.groupId}`">
    <header>
      <p v-if="ruleLink" class="rule">
        <NuxtLink :to="ruleLink" class="mono">{{ proposal.groupId }}</NuxtLink>
        <CatBadge :severity="proposal.severityOverride ?? proposal.severity" />
        <span v-if="title" class="title">{{ title }}</span>
      </p>
      <p class="line">
        <span class="muted">Scan proposes</span>
        <StatusChip :status="proposal.status" />
        <span class="tag">{{ CONFIDENCE_LABEL[proposal.confidence] }}</span>
        <span v-if="proposal.flags.needsCloserLook" class="tag" data-tone="warn">Needs a closer look</span>
      </p>
    </header>

    <p class="rationale">{{ proposal.rationale }}</p>

    <div v-if="guarded" class="notice guard">
      <p><strong>This is a {{ CAT_LABEL.high }} rule.</strong> A wrong Not a finding hides a serious problem, so the scan only offers it when all three of these hold:</p>
      <ul>
        <li>its confidence is high,</li>
        <li>at least one citation points at code that was confirmed in the repository,</li>
        <li>a second review by the verify model ran and agreed.</li>
      </ul>
      <p>They held for this proposal. Read the cited code before accepting.</p>
    </div>
    <p v-else-if="proposal.flags.needsCloserLook" class="muted">The scan was not fully confident in this finding. Check the cited code before accepting it.</p>

    <ul v-if="proposal.evidence.length" class="evidence" aria-label="Cited code">
      <li v-for="(e, n) in proposal.evidence" :key="n">
        <EvidenceCode :path="e.path" :start-line="e.startLine" :code="e.quote" :commit-sha="e.commitSha" />
      </li>
    </ul>
    <p v-else class="muted">This proposal cites no code.</p>

    <template v-if="proposal.draftFindingDetails || editing">
      <GhostField v-if="editing" class="field">
        <GhostFieldLabel>Finding details to save with the decision</GhostFieldLabel>
        <GhostFieldControl v-slot="f"><GhostTextarea v-bind="f" v-model="details" class="textarea" :rows="5" /></GhostFieldControl>
      </GhostField>
      <div v-else class="draft">
        <p class="muted label">Draft finding details</p>
        <p class="draft-text">{{ proposal.draftFindingDetails }}</p>
      </div>
    </template>

    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <div v-if="canDecide" class="actions">
      <GhostButton class="btn" data-variant="primary" :loading="busy && !rejectOpen" @click="accept()">{{ acceptLabel }}</GhostButton>
      <GhostButton v-if="!editing" class="btn" @click="editing = true">Edit before accepting</GhostButton>
      <GhostButton class="btn" @click="rejectOpen = true">Reject</GhostButton>
    </div>
    <p v-else class="muted">A reviewer or team lead accepts or rejects proposals.</p>

    <ConfirmDialog v-model:open="confirmOpen" :title="`Accept Not a finding for ${proposal.groupId}?`" confirm-label="Accept Not a finding for a CAT I rule" :busy="busy" @confirm="accept(true)">
      <p>{{ proposal.groupId }} is a CAT I rule. Accepting records it as Not a finding under your name, with the cited code as evidence.</p>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    </ConfirmDialog>
    <ConfirmDialog v-model:open="rejectOpen" :title="`Reject the proposal for ${proposal.groupId}?`" confirm-label="Reject the proposal" :busy="busy" @confirm="reject">
      <p>The rule stays {{ STATUS_LABEL[proposal.currentStatus] }}. The rejection is kept in the rule's history.</p>
      <GhostField class="field">
        <GhostFieldLabel>Why, if you want to say</GhostFieldLabel>
        <GhostFieldControl v-slot="f"><GhostTextarea v-bind="f" v-model="reason" class="textarea" :rows="3" /></GhostFieldControl>
      </GhostField>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    </ConfirmDialog>
  </article>
</template>

<style scoped>
.proposal { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
header { display: grid; gap: 6px; }
header p { margin: 0; }
.rule, .line { display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center; }
.line .tag { margin-left: 0; }
.title { flex: 1 1 240px; min-width: 0; }
.rationale, .draft-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.guard { margin: 0; }
.guard p { margin: 0; }
.guard ul { margin: 6px 0; padding-left: 20px; }
.evidence { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.draft { border-left: 2px solid var(--astra-line-strong); padding-left: 12px; }
.label { margin: 0 0 2px; font-size: 12px; }
</style>

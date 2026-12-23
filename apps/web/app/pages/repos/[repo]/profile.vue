<script setup lang="ts">
import { FACT_QUESTION, type FactValue, type SystemProfile } from '~/utils/scans'

const { repo, repoId, base, canRead, canDecide } = await useRepoChecklist()
useHead({ title: () => `${repo.value.fullPath} system profile` })
if (!canRead) await navigateTo(base, { replace: true })
const api = useApi()
const { when } = useWhen()

const { data: profile, refresh } = await useFetch<SystemProfile>(`/api/repositories/${repoId}/profile`, { key: `profile-${repoId}` })
const form = reactive<{ notes: string; facts: Record<string, { value: FactValue; locked: boolean }> }>({ notes: '', facts: {} })
function fill() {
  form.notes = profile.value?.notes ?? ''
  form.facts = Object.fromEntries(Object.entries(profile.value?.facts ?? {}).map(([k, f]) => [k, { ...f }]))
}
fill()
const facts = computed(() => Object.keys(form.facts))
const dirty = computed(() => form.notes !== (profile.value?.notes ?? '') || facts.value.some((k) => form.facts[k]!.value !== profile.value?.facts[k]?.value || form.facts[k]!.locked !== profile.value?.facts[k]?.locked))

// A scan can change the profile while it is open. It is shown at once unless there are unsaved edits.
const changedElsewhere = ref(false)
useLive(['scan.finished'], async () => {
  if (saving.value) return
  if (dirty.value) { changedElsewhere.value = true; return }
  await refresh()
  fill()
})
async function takeTheirs() { await refresh(); fill(); changedElsewhere.value = false }

// Answering a question by hand locks it, so the next scan does not change the answer back.
function answer(k: string, v: FactValue) {
  form.facts[k] = { value: v, locked: v !== 'unknown' }
}

const saving = ref(false)
const error = ref('')
const saved = ref('')
async function save() {
  saving.value = true
  error.value = ''
  saved.value = ''
  try {
    profile.value = await api<SystemProfile>(`/api/repositories/${repoId}/profile`, { method: 'PUT', body: { notes: form.notes, facts: form.facts } })
    fill()
    changedElsewhere.value = false
    saved.value = 'Saved. The next scan uses these answers.'
  } catch (e) {
    error.value = errorText(e)
  } finally {
    saving.value = false
  }
}
const choices: { value: FactValue; label: string }[] = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }, { value: 'unknown', label: 'Not known' }]
</script>

<template>
  <div>
    <nav class="crumbs muted" aria-label="Breadcrumb"><NuxtLink :to="`${base}/scans`">Scans</NuxtLink> / System profile</nav>
    <div class="page-head">
      <div>
        <h1>System profile</h1>
        <p class="lede">
          What <span class="mono">{{ repo.fullPath }}</span> is. A scan uses these answers to decide which rules do not apply, and fills in what it can work out from the code.
          <template v-if="profile?.updatedAt">Last changed {{ when(profile.updatedAt) }}{{ profile.editedBy ? '' : ' by a scan' }}.</template>
        </p>
      </div>
    </div>

    <div v-if="changedElsewhere" class="notice elsewhere" role="status">
      <p>A scan updated this profile while you were editing. Your edits are still here.</p>
      <GhostButton class="btn" data-size="sm" @click="takeTheirs">Show the scan's version</GhostButton>
    </div>

    <form class="panel stack" @submit.prevent="save">
      <p v-if="!canDecide" class="muted">Your role can read the profile. A reviewer or team lead edits it.</p>
      <GhostField class="field">
        <GhostFieldLabel>Description</GhostFieldLabel>
        <GhostFieldControl v-slot="f"><GhostTextarea v-bind="f" v-model="form.notes" class="textarea" :rows="6" :readonly="!canDecide" /></GhostFieldControl>
        <GhostFieldDescription>The stack, how people sign in, what data it holds and where it runs. A scan writes a first version; once you edit it, scans leave it alone.</GhostFieldDescription>
      </GhostField>

      <h2>Questions that decide which rules apply</h2>
      <p class="muted">A locked answer is never changed by a scan. Answering yes or no locks it; unlock it to let scans decide again.</p>
      <ul class="facts">
        <li v-for="k in facts" :key="k">
          <span :id="`q-${k}`" class="q">{{ FACT_QUESTION[k] ?? k }}</span>
          <div class="a">
            <GhostSegmentedControl :model-value="form.facts[k]!.value" :aria-labelledby="`q-${k}`" class="choices" :disabled="!canDecide" @update:model-value="(v) => answer(k, v as FactValue)">
              <GhostSegmentedControlItem v-for="c in choices" :key="c.value" :value="c.value" class="btn" data-size="sm" :disabled="!canDecide">{{ c.label }}</GhostSegmentedControlItem>
            </GhostSegmentedControl>
            <label class="lock"><GhostCheckbox v-model="form.facts[k]!.locked" :disabled="!canDecide" :aria-label="`Lock the answer to: ${FACT_QUESTION[k] ?? k}`" /> <span aria-hidden="true">Locked</span></label>
          </div>
        </li>
      </ul>

      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
      <p v-if="saved" class="muted" role="status">{{ saved }}</p>
      <div v-if="canDecide" class="actions"><GhostButton type="submit" class="btn" data-variant="primary" :loading="saving" :disabled="!dirty">Save the profile</GhostButton></div>
    </form>
  </div>
</template>

<style scoped>
.elsewhere { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; }
.elsewhere p { margin: 0; }
h2 { margin: 8px 0 0; }
.facts { list-style: none; margin: 0; padding: 0; }
.facts li { display: flex; flex-wrap: wrap; gap: 8px 20px; align-items: center; justify-content: space-between; padding: 10px 0; border-top: 1px solid var(--astra-line); }
.q { flex: 1 1 320px; min-width: 0; }
.a { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; }
.choices { display: flex; gap: 6px; }
.lock { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; min-height: var(--astra-control-h-sm); }
</style>

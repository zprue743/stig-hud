<script setup lang="ts">
import type { PoamPlan } from '@astra/core'

/** The POA&M fields of an Open finding that a scan cannot know. They go straight into the POA&M download. */
const props = defineProps<{ itemId: string; plan: PoamPlan | null; canDecide: boolean }>()
const emit = defineEmits<{ saved: [] }>()
const api = useApi()

const blank = (): PoamPlan => ({ scheduledCompletion: null, milestones: [], mitigations: '', resources: '', pointOfContact: '' })
const form = reactive<PoamPlan>(blank())
const date = ref('')
function fill() {
  const p = props.plan ?? blank()
  Object.assign(form, { ...p, milestones: p.milestones.map((m) => ({ ...m })) })
  date.value = p.scheduledCompletion ?? ''
}
fill()
const dirty = computed(() => JSON.stringify({ ...form, scheduledCompletion: date.value || null }) !== JSON.stringify(props.plan ?? blank()))
// A change from someone else is shown at once unless there are unsaved edits here.
watch(() => props.plan, () => { if (!dirty.value || saving.value) fill() })

const saving = ref(false)
const error = ref('')
const note = ref('')
async function save() {
  saving.value = true
  error.value = ''
  note.value = ''
  try {
    await api(`/api/items/${props.itemId}/plan`, { method: 'PUT', body: { ...form, scheduledCompletion: date.value || null, milestones: form.milestones.filter((m) => m.text.trim()) } })
    note.value = 'Plan saved. The next POA&M download includes it.'
    emit('saved')
  } catch (e) { error.value = errorText(e) } finally { saving.value = false }
}
</script>

<template>
  <form class="panel stack" aria-labelledby="plan-h" @submit.prevent="save">
    <h2 id="plan-h">Plan</h2>
    <p class="muted">What goes in the POA&amp;M for this finding. Without a date, the POA&amp;M uses the team's default for the category and says so.</p>
    <fieldset class="stack plain" :disabled="!canDecide">
      <div class="row top">
        <div class="field">
          <label for="plan-date">Scheduled completion</label>
          <input id="plan-date" v-model="date" type="date" class="input">
        </div>
        <div class="field grow">
          <label for="plan-poc">Point of contact</label>
          <input id="plan-poc" v-model="form.pointOfContact" class="input" maxlength="300">
        </div>
      </div>
      <div class="field">
        <span class="label">Milestones</span>
        <ul v-if="form.milestones.length" class="steps">
          <li v-for="(m, i) in form.milestones" :key="i" class="row">
            <input v-model="m.text" class="input grow" :aria-label="`Milestone ${i + 1}`" maxlength="500">
            <input v-model="m.due" type="date" class="input" :aria-label="`Milestone ${i + 1} due date`">
            <GhostButton class="btn" data-size="sm" :aria-label="`Remove milestone ${i + 1}`" @click="form.milestones.splice(i, 1)">Remove</GhostButton>
          </li>
        </ul>
        <div><GhostButton class="btn" data-size="sm" :disabled="form.milestones.length >= 20" @click="form.milestones.push({ text: '', due: '' })">Add a milestone</GhostButton></div>
      </div>
      <div class="field">
        <label for="plan-mit">Mitigations in place until it is fixed</label>
        <textarea id="plan-mit" v-model="form.mitigations" class="textarea" rows="2" maxlength="5000" />
      </div>
      <div class="field">
        <label for="plan-res">Resources required</label>
        <input id="plan-res" v-model="form.resources" class="input" maxlength="2000">
      </div>
    </fieldset>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <p v-if="note" class="muted" role="status">{{ note }}</p>
    <div v-if="canDecide" class="actions"><GhostButton type="submit" class="btn" :loading="saving" :disabled="!dirty">Save plan</GhostButton></div>
  </form>
</template>

<style scoped>
.plain { border: 0; margin: 0; padding: 0; min-width: 0; }
.top { align-items: flex-start; }
.grow { flex: 1 1 200px; min-width: 0; }
.steps { list-style: none; margin: 0 0 8px; padding: 0; display: grid; gap: 8px; }
</style>

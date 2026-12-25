<script setup lang="ts">
import { requestLabel } from '~/utils/fixes'

/** What starts a scan of this repository without a person, and the record kept in the repository. */
const props = defineProps<{ repoId: string; canManage: boolean; canSync: boolean }>()
const api = useApi()

interface Settings {
  scanOnPush: boolean; scanOnPr: boolean; weeklyScan: boolean; recordInRepo: boolean
  connected: boolean; requestName: string; updates: 'webhook' | 'scheduled_check' | null
  webhook?: 'created' | 'exists' | 'manual' | 'not_connected' | 'not_needed'
}
const { data, refresh } = await useFetch<Settings>(`/api/repositories/${props.repoId}/settings`, { key: `repo-settings-${props.repoId}` })
const form = reactive({ scanOnPush: false, scanOnPr: false, weeklyScan: false, recordInRepo: false })
watchEffect(() => { if (data.value) Object.assign(form, { scanOnPush: data.value.scanOnPush, scanOnPr: data.value.scanOnPr, weeklyScan: data.value.weeklyScan, recordInRepo: data.value.recordInRepo }) })
const dirty = computed(() => !!data.value && (['scanOnPush', 'scanOnPr', 'weeklyScan', 'recordInRepo'] as const).some((k) => form[k] !== data.value![k]))

const busy = ref('')
const error = ref('')
const note = ref('')
const synced = ref<{ number: number; url: string } | null>(null)
async function save() {
  busy.value = 'save'
  error.value = ''
  note.value = ''
  try {
    const saved = await api<Settings>(`/api/repositories/${props.repoId}/settings`, { method: 'PUT', body: { ...form } })
    data.value = saved
    note.value = saved.webhook === 'manual'
      ? 'Saved. The code host did not let ASTRA add a webhook, so new commits are found by a check every 15 minutes. An admin can add the webhook by hand from Admin, Code hosts.'
      : saved.webhook === 'created' ? 'Saved. A webhook was added on the code host.' : 'Saved.'
  } catch (e) {
    error.value = errorText(e)
    await refresh()
  } finally {
    busy.value = ''
  }
}
async function sync() {
  busy.value = 'sync'
  error.value = ''
  note.value = ''
  synced.value = null
  try {
    synced.value = await api<{ number: number; url: string }>(`/api/repositories/${props.repoId}/sync-record`, { method: 'POST', body: {} })
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = ''
  }
}
const choices = computed(() => [
  { key: 'scanOnPush' as const, label: 'Scan when the default branch changes', help: 'Assesses the rules that rest on the changed files and proposes answers for review.' },
  { key: 'scanOnPr' as const, label: `Scan each ${data.value?.requestName ?? 'pull request'}`, help: `Leaves one comment naming the rules that would become Open. Nothing in the checklist changes.` },
  { key: 'weeklyScan' as const, label: 'Scan every rule once a week', help: 'Early on Monday (UTC), on the default branch.' },
  { key: 'recordInRepo' as const, label: 'Keep the checklist in the repository', help: `Writes the checklist and system profile under .stig/, only ever through a ${data.value?.requestName ?? 'pull request'}.` },
])
</script>

<template>
  <section v-if="data" class="panel stack" aria-labelledby="auto-h">
    <h2 id="auto-h">Automatic scans and the record</h2>
    <p v-if="!data.connected" class="muted">Not connected to a code host, so scans cannot start on their own.</p>
    <template v-else>
      <p class="muted">Off until a team lead turns them on. These scans count toward the team's monthly tokens.</p>
      <ul class="choices">
        <li v-for="c in choices" :key="c.key">
          <label><GhostCheckbox v-model="form[c.key]" :disabled="!canManage" :aria-label="c.label" /> <span aria-hidden="true">{{ c.label }}</span></label>
          <p class="muted">{{ c.help }}</p>
        </li>
      </ul>
      <p v-if="data.updates === 'webhook' && (data.scanOnPush || data.scanOnPr)" class="muted">The code host tells ASTRA about new commits by webhook.</p>
      <template v-else>
        <p v-if="data.scanOnPush" class="muted">No webhook delivery has arrived yet. ASTRA asks the code host for new commits every 15 minutes.</p>
        <p v-if="data.scanOnPr" class="notice">No webhook delivery has arrived yet, and scans of a {{ data.requestName }} need one. An admin finds the address under Admin, Code hosts.</p>
      </template>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
      <p v-if="note" class="notice" role="status">{{ note }}</p>
      <p v-if="synced" class="notice" role="status">Opened <a :href="synced.url" target="_blank" rel="noopener noreferrer">{{ requestLabel(data.requestName, synced.number) }}<span class="visually-hidden"> (opens in a new tab)</span></a> with the record.</p>
      <div class="actions">
        <GhostButton v-if="canManage" class="btn" data-variant="primary" :loading="busy === 'save'" :disabled="!dirty" @click="save">Save</GhostButton>
        <GhostButton v-if="canSync && data.recordInRepo" class="btn" :loading="busy === 'sync'" @click="sync">Update the record now</GhostButton>
      </div>
      <p v-if="!canManage" class="muted">A team lead changes these.</p>
    </template>
  </section>
</template>

<style scoped>
.choices { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.choices label { display: flex; gap: 8px; align-items: center; font-weight: 500; cursor: pointer; }
.choices p { margin: 2px 0 0 26px; font-size: 13px; }
</style>

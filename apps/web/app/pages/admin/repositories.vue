<script setup lang="ts">
useHead({ title: 'Repositories' })
const api = useApi()
const { data: repos, refresh } = await useFetch('/api/admin/repositories', { default: () => [] })
const { data: teams } = await useFetch('/api/admin/teams', { default: () => [] })
const teamOptions = computed(() => teams.value.filter((t) => !t.archivedAt).map((t) => ({ value: t.id, label: t.name })))
const moving = ref<{ id: string; fullPath: string; from: string; to: string } | null>(null)
const open = computed({ get: () => moving.value !== null, set: (v) => { if (!v) moving.value = null } })
const busy = ref(false)
const error = ref('')
const teamName = (id: string) => teams.value.find((t) => t.id === id)?.name ?? ''

function ask(r: { id: string; fullPath: string; teamId: string }, to: string) {
  if (to !== r.teamId) moving.value = { id: r.id, fullPath: r.fullPath, from: r.teamId, to }
}
async function move() {
  if (!moving.value) return
  busy.value = true
  error.value = ''
  try {
    await api(`/api/admin/repositories/${moving.value.id}/move`, { method: 'POST', body: { teamId: moving.value.to } })
    moving.value = null
    await refresh()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="panel" aria-labelledby="repos-h">
    <h2 id="repos-h">Repositories</h2>
    <p class="muted">Every repository and the team that owns it. A repository belongs to one team. Moving one is written to the audit log.</p>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <p v-if="repos.length === 0" class="muted">No repositories yet.</p>
    <div v-else class="table-scroll">
      <table class="plain">
        <thead><tr><th>Repository</th><th>Kind</th><th>Team</th></tr></thead>
        <tbody>
          <tr v-for="r in repos" :key="r.id">
            <td><NuxtLink :to="`/repos/${r.id}`">{{ r.fullPath }}</NuxtLink></td>
            <td>{{ r.codeHostId ? 'Connected' : 'Tracked by hand' }}</td>
            <td><AppSelect :model-value="r.teamId" :options="teamOptions" :label="`Team that owns ${r.fullPath}`" size="sm" @update:model-value="(to) => ask(r, to)" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <ConfirmDialog v-model:open="open" title="Move this repository?" confirm-label="Move repository" :busy="busy" @confirm="move">
      <p v-if="moving">People in {{ teamName(moving.from) }} will lose access to <b>{{ moving.fullPath }}</b> and its checklist, and people in {{ teamName(moving.to) }} will gain it.</p>
    </ConfirmDialog>
  </section>
</template>

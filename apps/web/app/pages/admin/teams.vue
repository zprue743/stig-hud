<script setup lang="ts">
useHead({ title: 'Teams' })
const api = useApi()
const { load } = useSession()
const { data: teams, refresh } = await useFetch('/api/admin/teams', { default: () => [] })
const name = ref('')
const busy = ref(false)
const error = ref('')

async function run(fn: () => Promise<unknown>) {
  busy.value = true
  error.value = ''
  try {
    await fn()
    await Promise.all([refresh(), load()])
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
const create = () => run(async () => {
  await api('/api/admin/teams', { method: 'POST', body: { name: name.value } })
  name.value = ''
})
const setArchived = (id: string, archived: boolean) => run(() => api(`/api/admin/teams/${id}`, { method: 'PATCH', body: { archived } }))
</script>

<template>
  <div>
    <section class="panel" aria-labelledby="new-team-h">
      <h2 id="new-team-h">Create a team</h2>
      <form class="row" @submit.prevent="create">
        <GhostInput v-model="name" class="input wide" required aria-label="Team name" placeholder="Team name" />
        <GhostButton type="submit" class="btn" data-variant="primary" :loading="busy">Create team</GhostButton>
      </form>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    </section>

    <section class="panel" aria-labelledby="teams-h">
      <h2 id="teams-h">Teams</h2>
      <p v-if="teams.length === 0" class="muted">No teams yet.</p>
      <div v-else class="table-scroll">
        <table class="plain">
          <thead><tr><th>Team</th><th>Repositories</th><th>State</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            <tr v-for="t in teams" :key="t.id">
              <td><NuxtLink :to="`/teams/${t.id}`">{{ t.name }}</NuxtLink> <span v-if="t.managedByFile" class="muted">Defined in the access file</span></td>
              <td>{{ t.repositoryCount }}</td>
              <td>{{ t.archivedAt ? 'Archived' : 'Active' }}</td>
              <td class="right">
                <GhostButton class="btn" data-size="sm" :disabled="busy" @click="setArchived(t.id, !t.archivedAt)">{{ t.archivedAt ? 'Restore' : 'Archive' }}</GhostButton>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted foot">An archived team's data is kept and hidden from everyone.</p>
    </section>
  </div>
</template>

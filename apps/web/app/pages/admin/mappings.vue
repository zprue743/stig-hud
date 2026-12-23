<script setup lang="ts">
import { roleLabel, roleOptions } from '../../utils/roles'

useHead({ title: 'Group mappings' })
const api = useApi()
const { data: mappings, refresh } = await useFetch('/api/admin/mappings', { default: () => [] })
const { data: teams } = await useFetch('/api/admin/teams', { default: () => [] })
const { data: settings } = await useFetch('/api/settings')
const form = reactive({ groupPath: '', role: 'reviewer', teamId: 'all' })
const busy = ref(false)
const error = ref('')
const teamOptions = computed(() => [{ value: 'all', label: 'All teams' }, ...teams.value.filter((t) => !t.archivedAt).map((t) => ({ value: t.id, label: t.name }))])
const roles = [...roleOptions, { value: 'admin', label: 'Admin' }]

async function run(fn: () => Promise<unknown>) {
  busy.value = true
  error.value = ''
  try {
    await fn()
    await refresh()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
const add = () => run(async () => {
  await api('/api/admin/mappings', { method: 'POST', body: { groupPath: form.groupPath, role: form.role, teamId: form.teamId === 'all' || form.role === 'admin' ? null : form.teamId } })
  form.groupPath = ''
})
const remove = (id: string) => run(() => api(`/api/admin/mappings/${id}`, { method: 'DELETE' }))
</script>

<template>
  <div>
    <p v-if="settings?.authMode !== 'oidc'" class="notice">Group mappings take effect with OIDC sign-in. This installation signs in with {{ settings?.authMode === 'dev' ? 'the development sign-in' : 'GitHub' }}, which has no groups, so access is given per person.</p>
    <section class="panel" aria-labelledby="new-map-h">
      <h2 id="new-map-h">Add a mapping</h2>
      <p class="muted">Members of an identity-provider group get a role in a team. ASTRA follows the group at each person's next sign-in. Group names are matched exactly.</p>
      <form class="row" @submit.prevent="add">
        <GhostInput v-model="form.groupPath" class="input wide" required aria-label="Group" placeholder="/ASTRA/Payments/Developers" />
        <span class="muted">gets</span>
        <AppSelect v-model="form.role" :options="roles" label="Role" />
        <template v-if="form.role !== 'admin'">
          <span class="muted">in</span>
          <AppSelect v-model="form.teamId" :options="teamOptions" label="Team" />
        </template>
        <GhostButton type="submit" class="btn" data-variant="primary" :loading="busy">Add mapping</GhostButton>
      </form>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    </section>
    <section class="panel" aria-labelledby="maps-h">
      <h2 id="maps-h">Mappings</h2>
      <p v-if="mappings.length === 0" class="muted">No mappings yet.</p>
      <div v-else class="table-scroll">
        <table class="plain">
          <thead><tr><th>Group</th><th>Role</th><th>Team</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            <tr v-for="m in mappings" :key="m.id">
              <td class="mono">{{ m.groupPath }}</td>
              <td>{{ roleLabel(m.role) }}</td>
              <td>{{ m.role === 'admin' ? 'Whole installation' : (m.teamName ?? 'All teams') }}</td>
              <td class="right">
                <span v-if="m.managedByFile" class="muted">Defined in the access file</span>
                <GhostButton v-else class="btn" data-size="sm" :disabled="busy" :aria-label="`Remove mapping for ${m.groupPath}`" @click="remove(m.id)">Remove</GhostButton>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { roleLabel, roleOptions, dateTime } from '../../utils/roles'

useHead({ title: 'People' })
const api = useApi()
const { boot } = useSession()
const { data: people, refresh } = await useFetch('/api/admin/people', { default: () => [] })
const { data: teams } = await useFetch('/api/admin/teams', { default: () => [] })
const busy = ref(false)
const error = ref('')
const teamOptions = computed(() => [{ value: 'all', label: 'All teams' }, ...teams.value.filter((t) => !t.archivedAt).map((t) => ({ value: t.id, label: t.name }))])
const draft = reactive<Record<string, { teamId: string; role: string }>>({})
const draftFor = (id: string) => (draft[id] ??= { teamId: 'all', role: 'viewer' })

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
const patch = (id: string, body: Record<string, boolean>) => run(() => api(`/api/admin/people/${id}`, { method: 'PATCH', body }))
const grant = (id: string) => run(() => api('/api/admin/grants', { method: 'POST', body: { userId: id, teamId: draftFor(id).teamId === 'all' ? null : draftFor(id).teamId, role: draftFor(id).role } }))
const revoke = (grantId: string) => run(() => api(`/api/admin/grants/${grantId}`, { method: 'DELETE' }))
</script>

<template>
  <section class="panel" aria-labelledby="people-h">
    <h2 id="people-h">People</h2>
    <p class="muted">Everyone who has signed in. To add someone who has not signed in yet, invite them from a team's page.</p>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <div class="people">
      <article v-for="p in people" :key="p.id" class="person" :data-inactive="!p.active">
        <header class="row between">
          <div>
            <b>{{ p.name || p.login }}</b> <span class="muted mono">{{ p.login }}</span>
            <span v-if="p.isAdmin" class="tag">Admin</span>
            <span v-if="!p.active" class="tag">Deactivated</span>
            <p class="muted">Last sign-in: {{ dateTime(p.lastSeenAt) }}</p>
          </div>
          <div class="actions">
            <GhostButton class="btn" data-size="sm" :disabled="busy" @click="patch(p.id, { isAdmin: !p.isAdmin })">{{ p.isAdmin ? 'Remove admin' : 'Make admin' }}</GhostButton>
            <GhostButton class="btn" data-size="sm" :disabled="busy || p.id === boot?.user?.id" @click="patch(p.id, { active: !p.active })">{{ p.active ? 'Deactivate' : 'Reactivate' }}</GhostButton>
          </div>
        </header>
        <ul v-if="p.grants.length" class="grants">
          <li v-for="g in p.grants" :key="g.id">
            <span>{{ roleLabel(g.role) }} in {{ g.teamName ?? 'all teams' }}</span>
            <span v-if="g.source === 'group'" class="muted">From an identity group</span>
            <GhostButton v-else class="btn" data-size="sm" :disabled="busy" :aria-label="`Remove ${roleLabel(g.role)} in ${g.teamName ?? 'all teams'} from ${p.login}`" @click="revoke(g.id)">Remove</GhostButton>
          </li>
        </ul>
        <p v-else-if="!p.isAdmin" class="muted">No access to any team.</p>
        <div class="row">
          <AppSelect v-model="draftFor(p.id).role" :options="roleOptions" :label="`Role for ${p.login}`" size="sm" />
          <span class="muted">in</span>
          <AppSelect v-model="draftFor(p.id).teamId" :options="teamOptions" :label="`Team for ${p.login}`" size="sm" />
          <GhostButton class="btn" data-size="sm" :disabled="busy" @click="grant(p.id)">Add access</GhostButton>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.people { display: grid; gap: 12px; margin-top: 12px; }
.person { border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); padding: 14px; display: grid; gap: 10px; }
.person[data-inactive='true'] { opacity: 0.7; }
.between { justify-content: space-between; align-items: flex-start; }
.grants { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.grants li { display: flex; gap: 12px; align-items: center; justify-content: space-between; max-width: 560px; }
</style>

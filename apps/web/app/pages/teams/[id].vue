<script setup lang="ts">
import { ROLE_HELP, roleLabel, roleOptions } from '../../utils/roles'
import type { Role } from '@astra/core'

const route = useRoute()
const api = useApi()
const id = computed(() => String(route.params.id))
const { data, refresh, error: loadError } = await useFetch(() => `/api/teams/${id.value}`)
if (loadError.value) throw createError({ statusCode: loadError.value.statusCode ?? 404, statusMessage: 'Page not found', fatal: true })
useHead({ title: () => data.value?.team.name ?? 'Team' })

const form = reactive({ login: '', role: 'reviewer' as Role })
const busy = ref(false)
const error = ref('')
const note = ref('')
async function run(fn: () => Promise<unknown>) {
  busy.value = true
  error.value = ''
  note.value = ''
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
  const r = await api<{ kind: string }>(`/api/teams/${id.value}/members`, { method: 'POST', body: { login: form.login, role: form.role } })
  note.value = r.kind === 'grant' ? `${form.login} now has access.` : `${form.login} has not signed in yet. They will get access the first time they do.`
  form.login = ''
})
const removeMember = (grantId: string) => run(() => api(`/api/teams/${id.value}/members/${grantId}`, { method: 'DELETE' }))
const removeInvite = (invId: string) => run(() => api(`/api/teams/${id.value}/invitations/${invId}`, { method: 'DELETE' }))

const INTERVALS = ['30', '60', '90']
const s = data.value?.team.settings ?? {}
const interval = ref(!('reviewIntervalDays' in s) ? 'default' : s.reviewIntervalDays === null ? 'off' : INTERVALS.includes(String(s.reviewIntervalDays)) ? String(s.reviewIntervalDays) : 'custom')
const customDays = ref(String(s.reviewIntervalDays ?? 90))
const intervalOptions = [{ value: 'default', label: 'Use the installation default' }, { value: '30', label: '30 days' }, { value: '60', label: '60 days' }, { value: '90', label: '90 days' }, { value: 'custom', label: 'Custom' }, { value: 'off', label: 'Off' }]
const saveInterval = () => run(async () => {
  const body = interval.value === 'default' ? { useDefaultInterval: true } : { reviewIntervalDays: interval.value === 'off' ? null : Number(interval.value === 'custom' ? customDays.value : interval.value) }
  await api(`/api/teams/${id.value}/settings`, { method: 'PUT', body })
  note.value = 'Review interval saved.'
})

// Days allowed to close a finding when no completion date has been planned, by category.
const due = reactive({ high: String(s.poamDueDays?.high ?? 30), medium: String(s.poamDueDays?.medium ?? 90), low: String(s.poamDueDays?.low ?? 180) })
const dueValid = computed(() => Object.values(due).every((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 3650))
const saveDue = () => run(async () => {
  await api(`/api/teams/${id.value}/settings`, { method: 'PUT', body: { poamDueDays: { high: Number(due.high), medium: Number(due.medium), low: Number(due.low) } } })
  note.value = 'POA&M default dates saved.'
})
</script>

<template>
  <div v-if="data">
    <div class="page-head">
      <div>
        <h1>{{ data.team.name }}</h1>
        <p class="lede">The people, repositories and settings of this team.</p>
      </div>
    </div>
    <p v-if="error" class="notice error-text" role="alert">{{ error }}</p>
    <p v-if="note" class="notice" role="status">{{ note }}</p>

    <section class="panel stack" aria-labelledby="members-h">
      <h2 id="members-h">People</h2>
      <form class="row" @submit.prevent="add">
        <GhostInput v-model="form.login" class="input wide" required aria-label="Sign-in name" :placeholder="data.authMode === 'github' ? 'GitHub username' : 'Sign-in name'" />
        <AppSelect v-model="form.role" :options="roleOptions" label="Role" />
        <GhostButton type="submit" class="btn" data-variant="primary" :loading="busy">Add person</GhostButton>
      </form>
      <p class="muted">{{ ROLE_HELP[form.role] }}</p>
      <div class="table-scroll">
        <table class="plain">
          <thead><tr><th>Person</th><th>Role</th><th>How</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            <tr v-for="m in data.members" :key="m.grantId">
              <td>{{ m.name || m.login }} <span class="muted mono">{{ m.login }}</span><span v-if="!m.active" class="tag">Deactivated</span></td>
              <td>{{ roleLabel(m.role) }}</td>
              <td class="muted">{{ m.source === 'group' ? 'Identity group' : m.allTeams ? 'Granted for all teams' : 'Added to this team' }}</td>
              <td class="right">
                <GhostButton v-if="m.source === 'manual' && !m.allTeams" class="btn" data-size="sm" :disabled="busy" :aria-label="`Remove ${m.login}`" @click="removeMember(m.grantId)">Remove</GhostButton>
              </td>
            </tr>
            <tr v-for="i in data.invitations" :key="i.id">
              <td><span class="mono">{{ i.login }}</span></td>
              <td>{{ roleLabel(i.role) }}</td>
              <td class="muted">Invited, has not signed in yet</td>
              <td class="right"><GhostButton class="btn" data-size="sm" :disabled="busy" :aria-label="`Withdraw the invitation for ${i.login}`" @click="removeInvite(i.id)">Withdraw</GhostButton></td>
            </tr>
            <tr v-if="data.members.length + data.invitations.length === 0"><td colspan="4" class="muted">Nobody yet.</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section v-if="data.mappings.length" class="panel" aria-labelledby="groups-h">
      <h2 id="groups-h">Identity groups</h2>
      <ul class="simple">
        <li v-for="g in data.mappings" :key="g.id"><span class="mono">{{ g.groupPath }}</span> gets {{ roleLabel(g.role).toLowerCase() }}<span v-if="g.allTeams" class="muted"> (all teams)</span></li>
      </ul>
      <p class="muted foot">Group mappings are managed by an ASTRA admin.</p>
    </section>

    <section class="panel" aria-labelledby="team-repos-h">
      <h2 id="team-repos-h">Repositories</h2>
      <p v-if="data.repositories.length === 0" class="muted">No repositories yet. Add one from the Repositories page.</p>
      <ul v-else class="simple">
        <li v-for="r in data.repositories" :key="r.id"><NuxtLink :to="`/repos/${r.id}`">{{ r.fullPath }}</NuxtLink></li>
      </ul>
    </section>

    <section class="panel stack" aria-labelledby="team-settings-h">
      <h2 id="team-settings-h">Re-review of answers entered by hand</h2>
      <p class="muted">How long a Not a finding answer set by hand stands before it comes up for another look.</p>
      <div class="row">
        <AppSelect v-model="interval" :options="intervalOptions" label="Review interval" />
        <GhostInput v-if="interval === 'custom'" v-model="customDays" class="input narrow" inputmode="numeric" aria-label="Days (1 to 730)" />
        <GhostButton class="btn" :loading="busy" @click="saveInterval">Save interval</GhostButton>
      </div>
    </section>

    <section class="panel stack" aria-labelledby="poam-h">
      <h2 id="poam-h">POA&amp;M default completion dates</h2>
      <p class="muted">When an Open finding has no planned completion date, the POA&amp;M uses the day it was opened plus this many days.</p>
      <div class="row">
        <div class="field"><label for="due-high">CAT I, days</label><GhostInput id="due-high" v-model="due.high" class="input narrow" inputmode="numeric" /></div>
        <div class="field"><label for="due-medium">CAT II, days</label><GhostInput id="due-medium" v-model="due.medium" class="input narrow" inputmode="numeric" /></div>
        <div class="field"><label for="due-low">CAT III, days</label><GhostInput id="due-low" v-model="due.low" class="input narrow" inputmode="numeric" /></div>
      </div>
      <div class="actions"><GhostButton class="btn" :loading="busy" :disabled="!dueValid" @click="saveDue">Save default dates</GhostButton></div>
    </section>
  </div>
</template>

<style scoped>
.simple { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
.narrow { width: 90px; }
</style>

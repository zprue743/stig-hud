<script setup lang="ts">
import { dateTime } from '../../utils/roles'

useHead({ title: 'Audit log' })
const page = ref(1)
const team = ref('any')
const actor = ref('any')
const { data: teams } = await useFetch('/api/admin/teams', { default: () => [] })
const { data: people } = await useFetch('/api/admin/people', { default: () => [] })
const query = computed(() => ({ page: page.value, ...(team.value !== 'any' ? { team: team.value } : {}), ...(actor.value !== 'any' ? { actor: actor.value } : {}) }))
const { data } = await useFetch('/api/audit', { query })
watch([team, actor], () => { page.value = 1 })
const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / (data.value?.pageSize ?? 50))))
const teamName = (id: string | null) => (id ? (teams.value.find((t) => t.id === id)?.name ?? '') : '')
const detail = (d: unknown) => (d && typeof d === 'object' && Object.keys(d).length ? Object.entries(d as Record<string, unknown>).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(', ') : '')
</script>

<template>
  <section class="panel" aria-labelledby="audit-h">
    <h2 id="audit-h">Audit log</h2>
    <div class="row controls">
      <AppSelect v-model="team" :options="[{ value: 'any', label: 'Any team' }, ...teams.map((t) => ({ value: t.id, label: t.name }))]" label="Team" />
      <AppSelect v-model="actor" :options="[{ value: 'any', label: 'Anyone' }, ...people.map((p) => ({ value: p.id, label: p.login }))]" label="Person" />
      <span class="muted">{{ data?.total ?? 0 }} entries</span>
    </div>
    <div class="table-scroll" tabindex="0" role="region" aria-labelledby="audit-h">
      <table class="plain">
        <thead><tr><th>When</th><th>Who</th><th>What</th><th>Subject</th><th>Team</th><th>Detail</th></tr></thead>
        <tbody>
          <tr v-for="r in data?.rows ?? []" :key="r.id">
            <td class="nowrap">{{ dateTime(r.at) }}</td>
            <td>{{ r.actorLogin ?? r.actor }}</td>
            <td :title="r.action">{{ auditLabel(r.action) }}</td>
            <td>{{ r.subject }}</td>
            <td>{{ teamName(r.teamId) }}</td>
            <td class="muted">{{ detail(r.detail) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="pages > 1" class="row pager">
      <GhostButton class="btn" data-size="sm" :disabled="page <= 1" @click="page--">Newer</GhostButton>
      <span class="muted">Page {{ page }} of {{ pages }}</span>
      <GhostButton class="btn" data-size="sm" :disabled="page >= pages" @click="page++">Older</GhostButton>
    </div>
  </section>
</template>

<style scoped>
.controls { margin-bottom: 12px; }
.pager { margin-top: 12px; }
.nowrap { white-space: nowrap; }
</style>

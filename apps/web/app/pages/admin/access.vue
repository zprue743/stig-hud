<script setup lang="ts">
import { roleLabel } from '../../utils/roles'

useHead({ title: 'Who can see what' })
const { data: people } = await useFetch('/api/admin/people', { default: () => [] })
const { data: repos } = await useFetch('/api/admin/repositories', { default: () => [] })
const rf = useRequestFetch()
const by = ref<'user' | 'repository'>('user')
const userId = ref('')
const repoId = ref('')
const query = computed(() => (by.value === 'user' ? (userId.value ? { user: userId.value } : null) : (repoId.value ? { repository: repoId.value } : null)))
const { data: result } = await useAsyncData('effective-access', () => (query.value ? rf('/api/admin/effective-access', { query: query.value }) : Promise.resolve(null)), { watch: [query] })
const csv = computed(() => (query.value ? `/api/admin/effective-access?${new URLSearchParams([...Object.entries(query.value), ['format', 'csv']])}` : ''))
const byUser = computed(() => (result.value && typeof result.value === 'object' && 'teams' in result.value ? result.value : null))
const byRepo = computed(() => (result.value && typeof result.value === 'object' && 'people' in result.value ? result.value : null))
</script>

<template>
  <section class="panel" aria-labelledby="access-h">
    <h2 id="access-h">Who can see what</h2>
    <p class="muted">For account reviews: pick a person to see everything they can reach, or a repository to see everyone who can reach it, with the reason for each.</p>
    <div class="row controls">
      <GhostSegmentedControl v-model="by" aria-label="Look up by" class="seg-group">
        <GhostSegmentedControlItem value="user" class="btn" data-size="sm">By person</GhostSegmentedControlItem>
        <GhostSegmentedControlItem value="repository" class="btn" data-size="sm">By repository</GhostSegmentedControlItem>
      </GhostSegmentedControl>
      <AppSelect v-if="by === 'user'" v-model="userId" :options="people.map((p) => ({ value: p.id, label: p.name ? `${p.name} (${p.login})` : p.login }))" label="Person" placeholder="Choose a person" />
      <AppSelect v-else v-model="repoId" :options="repos.map((r) => ({ value: r.id, label: r.fullPath, group: r.teamName }))" label="Repository" placeholder="Choose a repository" />
      <a v-if="csv" class="btn" :href="csv" download>Download CSV</a>
    </div>

    <template v-if="byUser">
      <p v-if="byUser.teams.length === 0" class="muted">{{ byUser.user.active ? 'This person cannot reach any team.' : 'This person is deactivated and cannot reach anything.' }}</p>
      <div v-else class="table-scroll">
        <table class="plain">
          <thead><tr><th>Team</th><th>Role</th><th>Why</th><th>Repositories</th></tr></thead>
          <tbody>
            <tr v-for="t in byUser.teams" :key="t.teamId">
              <td>{{ t.teamName }}</td><td>{{ roleLabel(t.role) }}</td><td>{{ t.reasons.join('; ') }}</td>
              <td>{{ t.repositories.join(', ') || 'None' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <template v-else-if="byRepo">
      <div class="table-scroll">
        <table class="plain">
          <thead><tr><th>Person</th><th>Role</th><th>Why</th></tr></thead>
          <tbody>
            <tr v-for="p in byRepo.people" :key="p.id">
              <td>{{ p.name || p.login }} <span class="muted mono">{{ p.login }}</span></td><td>{{ roleLabel(p.role) }}</td><td>{{ p.reasons.join('; ') }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.controls { margin: 12px 0; }
.seg-group { display: inline-flex; gap: 4px; }
</style>

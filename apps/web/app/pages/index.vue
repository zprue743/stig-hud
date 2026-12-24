<script setup lang="ts">
useHead({ title: 'Repositories' })
const { boot, allowed } = useSession()
const api = useApi()
const { data: repos, refresh } = await useFetch('/api/repositories', { key: 'repositories', default: () => [] })

const { running } = useRunning()
const workIn = (repoId: string) => running.value.filter((w) => w.repositoryId === repoId)

const byTeam = computed(() => (boot.value?.teams ?? []).map((t) => ({ ...t, repos: (repos.value ?? []).filter((r) => r.teamId === t.id) })))
const canAdd = computed(() => (boot.value?.teams ?? []).filter((t) => allowed('repository.connect', t.id)))

/** One line on where a repository stands, for its row in the list. */
function progress(c: { total: number; open: number; notReviewed: number } | null): string {
  if (!c) return 'No checklist yet'
  if (c.notReviewed === c.total) return `${c.total} rules, none reviewed yet`
  return `${c.open} open, ${c.notReviewed} of ${c.total} not reviewed`
}

const adding = ref(false)
const form = reactive({ teamId: '', fullPath: '' })
const busy = ref(false)
const error = ref('')
watchEffect(() => { if (!form.teamId && canAdd.value[0]) form.teamId = canAdd.value[0].id })

async function add() {
  busy.value = true
  error.value = ''
  try {
    const r = await api<{ id: string }>('/api/repositories', { method: 'POST', body: { teamId: form.teamId, fullPath: form.fullPath } })
    await refresh()
    await navigateTo(`/repos/${r.id}`)
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>Repositories</h1>
      </div>
      <div v-if="canAdd.length" class="actions">
        <GhostButton class="btn" @click="adding = !adding">Add a repository</GhostButton>
      </div>
    </div>

    <form v-if="adding" class="panel stack" @submit.prevent="add">
      <h2>Add a repository</h2>
      <p class="muted">Tracked by hand. To scan a repository, connect it under code hosts.</p>
      <div class="row top">
        <div class="field">
          <span id="add-team" class="label">Team</span>
          <AppSelect v-model="form.teamId" :options="canAdd.map((t) => ({ value: t.id, label: t.name }))" label="Team" />
        </div>
        <GhostField class="field grow">
          <GhostFieldLabel>Name or path</GhostFieldLabel>
          <GhostFieldControl v-slot="field">
            <GhostInput v-bind="field" v-model="form.fullPath" class="input" required placeholder="group/application" />
          </GhostFieldControl>
        </GhostField>
      </div>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
      <div class="actions">
        <GhostButton type="submit" class="btn" data-variant="primary" :loading="busy">Add repository</GhostButton>
        <GhostButton class="btn" @click="adding = false">Cancel</GhostButton>
      </div>
    </form>

    <p v-if="byTeam.length === 0" class="panel muted">
      You are not in a team yet. {{ boot?.user?.isAdmin ? 'Create the first team in the admin area.' : 'Ask an ASTRA admin or a team lead to add you.' }}
      <NuxtLink v-if="boot?.user?.isAdmin" to="/admin/teams">Open teams</NuxtLink>
    </p>

    <section v-for="t in byTeam" :key="t.id" class="panel" :aria-labelledby="`team-${t.id}`">
      <h2 :id="`team-${t.id}`">{{ t.name }}</h2>
      <p v-if="t.repos.length === 0" class="muted">No repositories yet.</p>
      <ul v-else class="repo-list">
        <li v-for="r in t.repos" :key="r.id">
          <NuxtLink :to="`/repos/${r.id}`" class="repo">
            <AppIcon name="repositories" />
            <span class="what">
              <span class="path mono">{{ r.fullPath }}</span>
              <span class="muted prog">{{ progress(r.checklist) }}</span>
              <span v-for="w in workIn(r.id)" :key="w.key" class="work"><GhostSpinner class="spin" label="In progress" />{{ w.kind === 'scan' ? 'Scan' : 'Fix' }}: {{ w.label.toLowerCase() }}<template v-if="w.total">, {{ w.done }} of {{ w.total }}</template></span>
            </span>
            <span v-if="!r.codeHostId" class="tag">Manual</span>
          </NuxtLink>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.top { align-items: flex-start; }
.grow { flex: 1; min-width: 220px; }
.repo-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(360px, 100%), 1fr)); gap: 12px; }
.repo { display: flex; align-items: center; gap: 10px; min-height: 52px; padding: 10px 14px; border: 1px solid var(--astra-line); border-radius: var(--astra-radius-control); color: var(--astra-text); text-decoration: none; }
.repo:hover { border-color: var(--astra-accent); background: var(--astra-hover); }
.repo .app-icon { color: var(--astra-accent); }
.what { flex: 1; min-width: 0; display: grid; gap: 2px; }
.path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.repo .tag { margin-left: 0; color: var(--astra-muted); }
.prog { font-size: 13px; }
.work { display: flex; align-items: center; gap: 7px; font-size: 13px; }
.work .spin { flex: none; width: 12px; height: 12px; color: var(--astra-accent); }
</style>

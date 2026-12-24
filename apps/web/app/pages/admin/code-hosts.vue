<script setup lang="ts">
import { useRepositoryPicker, type Remote, type RemoteList } from '~/composables/useRepositoryPicker'

useHead({ title: 'Code hosts' })
const api = useApi()
const route = useRoute()

interface Capabilities { version?: string | null; read?: boolean; write?: boolean; webhooks?: boolean; missing?: string[] }
interface Host {
  id: string; kind: string; name: string; baseUrl: string; authKind: string; hasCredentials: boolean
  tokenExpiresAt: string | null; expiresSoon: boolean; expired: boolean; webhookMode: string
  capabilities: Capabilities; lastTestedAt: string | null; repositoryCount: number
  repositories: { id: string; fullPath: string; team: string }[]
}
interface Kind { kind: string; label: string; defaultUrl: string; selfHosted: string; tokenHelp: string; app: boolean }

const fetcher = useRequestFetch()
const { data, refresh } = await useAsyncData('code-hosts', async () => {
  const [h, teams] = await Promise.all([fetcher<{ hosts: Host[]; kinds: Kind[] }>('/api/admin/code-hosts'), fetcher<{ id: string; name: string; archivedAt: string | null }[]>('/api/admin/teams')])
  return { ...h, teams }
})
const hosts = computed(() => data.value?.hosts ?? [])
const kinds = computed(() => data.value?.kinds ?? [])
const kindOf = (k: string) => kinds.value.find((x) => x.kind === k)
const teamOptions = computed(() => (data.value?.teams ?? []).filter((t) => !t.archivedAt).map((t) => ({ value: t.id, label: t.name })))

const busy = ref('')
const error = ref('')
const note = ref(route.query.installed === '1' ? 'The GitHub App is installed and the connection was tested.' : route.query.installed === '0' ? 'The App was installed, but no connection here owns it. Add the connection again from this page.' : '')
async function run(what: string, fn: () => Promise<void>) {
  busy.value = what
  error.value = ''
  note.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = ''
    await refresh()
  }
}

function stateOf(h: Host): { key: 'ok' | 'bad' | 'untested'; label: string } {
  if (h.capabilities.read === true) return { key: 'ok', label: 'Reads code' }
  if (h.capabilities.read === false) return { key: 'bad', label: 'Cannot read code' }
  return { key: 'untested', label: h.authKind === 'app' ? 'Not installed yet' : 'Not tested' }
}
// The server does not know the reader's time zone, so dates are shown in UTC until the page is mounted.
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const day = (d: string | null) => (!d ? '' : mounted.value ? new Date(d).toLocaleDateString(undefined, { dateStyle: 'medium' }) : d.slice(0, 10))
const updates = (h: Host) => (h.webhookMode === 'webhook' ? 'New commits arrive by webhook.' : 'No webhook delivery has arrived, so new commits are found by a check every 15 minutes.')
const hookFor = ref('')

// Adding a connection.
const form = reactive({ kind: 'github', name: '', baseUrl: '', token: '', method: 'app', fixes: false })
const formKind = computed(() => kindOf(form.kind))
watch(() => form.kind, () => { form.method = formKind.value?.app ? 'app' : 'token' })
const address = computed(() => form.baseUrl.trim() || formKind.value?.defaultUrl || '')
const usesApp = computed(() => !!formKind.value?.app && form.method === 'app')
const setupLink = computed(() => `/api/admin/code-hosts/github-setup?baseUrl=${encodeURIComponent(address.value)}&name=${encodeURIComponent(form.name.trim() || 'ASTRA')}${form.fixes ? '&fixes=1' : ''}`)
const add = () => run('add', async () => {
  await api('/api/admin/code-hosts', { method: 'POST', body: { kind: form.kind, name: form.name.trim() || `${formKind.value?.label ?? 'Code host'}`, baseUrl: address.value, token: form.token } })
  Object.assign(form, { name: '', baseUrl: '', token: '' })
  note.value = 'The connection was tested and saved.'
})

const test = (h: Host) => run(`test:${h.id}`, async () => { await api(`/api/admin/code-hosts/${h.id}/test`, { method: 'POST', body: {} }) })
const tokenFor = ref('')
const tokenText = ref('')
const replace = (h: Host) => run(`token:${h.id}`, async () => {
  await api(`/api/admin/code-hosts/${h.id}`, { method: 'PUT', body: { token: tokenText.value } })
  tokenFor.value = ''
  tokenText.value = ''
  note.value = `The token for ${h.name} was replaced. Connected repositories are unchanged.`
})
const removing = ref<Host | null>(null)
const removeOpen = ref(false)
const remove = () => run('remove', async () => {
  if (removing.value) await api(`/api/admin/code-hosts/${removing.value.id}`, { method: 'DELETE' })
  removeOpen.value = false
})

// A connection with many repositories shows the first few until asked for the rest.
const SHOWN = 6
const showAll = ref<Set<string>>(new Set())
function toggleAll(id: string) {
  const next = new Set(showAll.value)
  if (!next.delete(id)) next.add(id)
  showAll.value = next
}

// Connecting a repository: one picker open at a time.
const picker = reactive(useRepositoryPicker((id, q) => api<RemoteList>(`/api/admin/code-hosts/${id}/repositories`, { query: q ? { q } : {} }), errorText))
const team = ref('')
function togglePicker(h: Host) {
  if (picker.hostId === h.id) return picker.close()
  team.value ||= teamOptions.value[0]?.value ?? ''
  // GitHub has no search limited to what a connection can reach.
  return picker.open(h.id, h.kind !== 'github')
}
const connect = (h: Host, r: Remote) => run(`connect:${r.externalId}`, async () => {
  await api('/api/repositories', { method: 'POST', body: { teamId: team.value, fullPath: r.fullPath, codeHostId: h.id } })
  r.connected = true
  note.value = `${r.fullPath} is connected.`
})
</script>

<template>
  <div>
    <p class="lede muted">Where ASTRA reads code from. Credentials are encrypted and never shown again.</p>
    <p v-if="error" class="notice error-text" role="alert">{{ error }}</p>
    <p v-if="note" class="notice" role="status">{{ note }}</p>

    <p v-if="hosts.length === 0" class="muted">No code host yet. Scanning needs one.</p>
    <section v-for="h in hosts" :key="h.id" class="panel stack" :aria-label="h.name">
      <div class="head">
        <div>
          <h2>{{ h.name }}</h2>
          <p class="muted">{{ kindOf(h.kind)?.label ?? h.kind }} at <span class="mono">{{ h.baseUrl }}</span><template v-if="h.capabilities.version">, version {{ h.capabilities.version }}</template>. {{ h.authKind === 'app' ? 'GitHub App.' : 'Access token.' }} {{ h.repositoryCount }} {{ h.repositoryCount === 1 ? 'repository' : 'repositories' }} connected.</p>
        </div>
        <span class="state" :data-state="stateOf(h).key">{{ stateOf(h).label }}</span>
      </div>
      <div v-if="h.repositories.length" class="connected">
        <h3 class="lbl">Connected repositories</h3>
        <ul class="repo-list">
          <li v-for="r in h.repositories.slice(0, showAll.has(h.id) ? undefined : SHOWN)" :key="r.id">
            <NuxtLink :to="`/repos/${r.id}`" class="mono">{{ r.fullPath }}</NuxtLink><span class="muted team">{{ r.team }}</span>
          </li>
        </ul>
        <GhostButton v-if="h.repositories.length > SHOWN" class="btn" data-size="sm" :aria-expanded="showAll.has(h.id)" @click="toggleAll(h.id)">{{ showAll.has(h.id) ? 'Show fewer' : `Show all ${h.repositories.length}` }}</GhostButton>
      </div>
      <p v-if="h.expired" class="notice error-text">The token expired on {{ day(h.tokenExpiresAt) }}. Replace it to keep scanning.</p>
      <p v-else-if="h.expiresSoon" class="notice">The token expires on {{ day(h.tokenExpiresAt) }}. Replace it before then; connected repositories are kept.</p>
      <p v-else-if="h.tokenExpiresAt" class="muted">Token expires on {{ day(h.tokenExpiresAt) }}.</p>
      <p v-if="h.capabilities.read" class="muted">{{ updates(h) }}</p>
      <ul v-if="h.capabilities.missing?.length" class="missing">
        <li v-for="m in h.capabilities.missing" :key="m">{{ m }}</li>
      </ul>

      <form v-if="tokenFor === h.id" class="row" @submit.prevent="replace(h)">
        <GhostField class="field grow">
          <GhostFieldLabel>New access token</GhostFieldLabel>
          <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="tokenText" class="input wide" type="password" autocomplete="off" required /></GhostFieldControl>
        </GhostField>
        <GhostButton type="submit" class="btn" data-variant="primary" :loading="busy === `token:${h.id}`">Test and save token</GhostButton>
        <GhostButton type="button" class="btn" @click="tokenFor = ''">Cancel</GhostButton>
      </form>
      <div v-else class="actions">
        <GhostButton class="btn" data-variant="primary" :disabled="!h.capabilities.read" :aria-pressed="picker.hostId === h.id" @click="togglePicker(h)">Connect a repository</GhostButton>
        <GhostButton class="btn" :loading="busy === `test:${h.id}`" @click="test(h)">Test connection</GhostButton>
        <GhostButton v-if="h.authKind === 'token'" class="btn" @click="tokenFor = h.id; tokenText = ''">Replace token</GhostButton>
        <GhostButton class="btn" :aria-pressed="hookFor === h.id" @click="hookFor = hookFor === h.id ? '' : h.id">Webhook</GhostButton>
        <GhostButton class="btn" @click="removing = h; removeOpen = true">Remove</GhostButton>
      </div>
      <LazyHostWebhook v-if="hookFor === h.id" :host-id="h.id" :kind="h.kind" />

      <div v-if="picker.hostId === h.id" class="picker stack">
        <div class="row">
          <input v-model="picker.search" class="input grow" type="search" placeholder="Search repositories this connection can reach" aria-label="Search repositories">
          <AppSelect v-model="team" :options="teamOptions" label="Team that will own the repository" placeholder="Choose a team" />
        </div>
        <p v-if="teamOptions.length === 0" class="notice">Create a team first; a repository belongs to one team.</p>
        <p v-if="picker.error" class="notice error-text" role="alert">{{ picker.error }}</p>
        <p class="muted small count" role="status">
          <template v-if="picker.loading"><GhostSpinner class="spin" label="Loading" />{{ picker.total ? 'Searching the code host' : 'Loading repositories' }}</template>
          <template v-else-if="picker.query">{{ picker.matches.length }} {{ picker.matches.length === 1 ? 'match' : 'matches' }}</template>
          <template v-else-if="!picker.error">{{ picker.total }} {{ picker.total === 1 ? 'repository' : 'repositories' }}</template>
          <template v-if="picker.truncated && h.kind === 'github'"> Only the first {{ picker.total }} repositories can be listed and searched.</template>
        </p>
        <ul v-if="picker.matches.length" class="remotes">
          <li v-for="r in picker.matches" :key="r.externalId">
            <span><span class="mono">{{ r.fullPath }}</span> <span class="muted">{{ r.defaultBranch }}{{ r.private ? ', private' : '' }}</span></span>
            <span v-if="r.connected" class="muted">Connected</span>
            <GhostButton v-else class="btn" data-size="sm" :disabled="!team" :loading="busy === `connect:${r.externalId}`" @click="connect(h, r)">Connect</GhostButton>
          </li>
        </ul>
      </div>
    </section>

    <section class="panel stack" aria-labelledby="add-h">
      <h2 id="add-h">Add a connection</h2>
      <form class="stack" @submit.prevent="add">
        <div class="row top">
          <div class="field"><span class="label">Kind</span><AppSelect v-model="form.kind" :options="kinds.map((k) => ({ value: k.kind, label: k.label }))" label="Kind of code host" /></div>
          <GhostField class="field">
            <GhostFieldLabel>Name</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="form.name" class="input" maxlength="34" :placeholder="formKind?.label" /></GhostFieldControl>
            <span class="hint">A label for this connection.</span>
          </GhostField>
          <GhostField class="field grow">
            <GhostFieldLabel>Address</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="form.baseUrl" class="input wide" type="url" :placeholder="formKind?.defaultUrl" /></GhostFieldControl>
            <span class="hint">Leave empty for {{ formKind?.defaultUrl }}. For {{ formKind?.selfHosted }}, give the server's own address. This is never a link to a repository; you choose repositories after the connection is saved.</span>
          </GhostField>
        </div>
        <GhostSegmentedControl v-if="formKind?.app" v-model="form.method" class="methods" aria-label="How ASTRA signs in to the host">
          <GhostSegmentedControlItem value="app" class="btn">Create a GitHub App</GhostSegmentedControlItem>
          <GhostSegmentedControlItem value="token" class="btn">Use an access token</GhostSegmentedControlItem>
        </GhostSegmentedControl>
        <template v-if="usesApp">
          <p class="muted">ASTRA sends you to {{ address }} to create an App with the permissions it needs, and then to install it on the account or organization that owns the repositories. By default the App can only read code.</p>
          <label class="check"><GhostCheckbox v-model="form.fixes" aria-label="Also let ASTRA open fix pull requests" /> <span aria-hidden="true">Also let ASTRA open fix pull requests (adds write access to contents and pull requests)</span></label>
          <div class="actions"><a class="btn" data-variant="primary" :href="setupLink">Continue to create the App</a></div>
        </template>
        <template v-else>
          <GhostField class="field">
            <GhostFieldLabel>Access token</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="form.token" class="input wide" type="password" autocomplete="off" required /></GhostFieldControl>
            <span class="hint">{{ formKind?.tokenHelp }}</span>
          </GhostField>
          <div class="actions"><GhostButton type="submit" class="btn" data-variant="primary" :loading="busy === 'add'">Test and save connection</GhostButton></div>
          <p class="muted small">A connection that cannot read code is not saved.</p>
        </template>
      </form>
    </section>

    <ConfirmDialog v-model:open="removeOpen" :title="`Remove ${removing?.name ?? 'connection'}`" confirm-label="Remove connection" danger :busy="busy === 'remove'" @confirm="remove">
      <p>Its credentials are deleted. A connection that still has repositories cannot be removed.</p>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.connected { display: grid; gap: 8px; justify-items: start; }
.connected .lbl { margin: 0; }
.repo-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 4px 24px; width: 100%; }
.repo-list li { display: flex; flex-wrap: wrap; gap: 2px 10px; align-items: baseline; min-width: 0; }
.repo-list a { overflow-wrap: anywhere; }
.repo-list .team { font-size: 13px; }
.check { display: inline-flex; align-items: center; gap: 8px; margin: 0 0 12px; }
.lede { margin: 0 0 16px; max-width: 80ch; }
.head { display: flex; flex-wrap: wrap; gap: 8px 16px; justify-content: space-between; align-items: flex-start; }
.head h2 { margin: 0 0 4px; }
.head p, .panel p { margin: 0; overflow-wrap: anywhere; }
.state { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; white-space: nowrap; }
.state::before { content: ''; width: 9px; height: 9px; box-sizing: border-box; border: 1.5px solid var(--astra-nr); border-radius: 2px; }
.state[data-state='ok'] { color: var(--astra-naf-text); }
.state[data-state='ok']::before { background: var(--astra-naf); border-color: var(--astra-naf); border-radius: 50%; }
.state[data-state='bad'] { color: var(--astra-open-text); }
.state[data-state='bad']::before { background: var(--astra-open); border-color: var(--astra-open); }
.missing { margin: 0; padding-left: 18px; color: var(--astra-muted); font-size: 14px; display: grid; gap: 4px; }
.picker { border-top: 1px solid var(--astra-line); padding-top: 12px; }
.count { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.remotes { list-style: none; margin: 0; padding: 0; max-height: 320px; overflow: auto; }
.remotes li { display: flex; flex-wrap: wrap; gap: 6px 12px; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--astra-line); overflow-wrap: anywhere; }
.grow { flex: 1 1 260px; min-width: 0; }
.grow .input, .field .wide { width: 100%; box-sizing: border-box; }
.methods { display: inline-flex; flex-wrap: wrap; gap: 6px; }
.top { align-items: flex-start; }
.small { font-size: 13px; }
</style>

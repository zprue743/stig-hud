<script setup lang="ts">
useHead({ title: 'AI providers' })
const api = useApi()

import type { AwsView, BedrockSave } from '~/components/BedrockCard.vue'

type Kind = 'openai' | 'anthropic' | 'google' | 'openai_compatible' | 'bedrock'
interface Provider {
  id: string; kind: Kind; name: string; baseUrl: string | null; hasKey: boolean; keyLast4: string | null; aws: AwsView | null
  reachable: boolean | null; models: string[]; tested: Record<string, { toolCalling: boolean; structuredOutput: boolean }>; refused: Record<string, string>; error: string | null; lastTestedAt: string | null
}
interface Role { role: 'profile' | 'assess' | 'verify' | 'fix'; providerConfigId: string | null; modelId: string | null; label: string | null; structuredOutput: boolean | null; available: boolean | null }

const fetcher = useRequestFetch()
const { data, refresh } = await useAsyncData('providers', async () => {
  const [p, r, s] = await Promise.all([
    fetcher<{ providers: Provider[] }>('/api/providers'),
    fetcher<{ roles: Role[] }>('/api/model-roles'),
    fetcher<{ defaultTokenBudget: number; workerCount: number; exclusionGlobs: string[] }>('/api/settings'),
  ])
  return { providers: p.providers, roles: r.roles, settings: s }
})
const providers = computed(() => data.value?.providers ?? [])
const roles = computed(() => data.value?.roles ?? [])
useLive(['settings.changed'], (e) => { if (e.type === 'resync' || (e.type === 'settings.changed' && e.area === 'providers')) void refresh() })

const HOSTED: { kind: Exclude<Kind, 'openai_compatible' | 'bedrock'>; name: string; blurb: string }[] = [
  { kind: 'openai', name: 'OpenAI', blurb: 'Add an API key to use GPT models.' },
  { kind: 'anthropic', name: 'Anthropic', blurb: 'Add an API key to use Claude models.' },
  { kind: 'google', name: 'Google', blurb: 'Add an API key to use Gemini models.' },
]
const hosted = computed(() => HOSTED.map((h) => ({ ...h, provider: providers.value.find((p) => p.kind === h.kind) ?? null })))
const bedrock = computed(() => providers.value.find((p) => p.kind === 'bedrock') ?? null)
const endpoints = computed(() => providers.value.filter((p) => p.kind === 'openai_compatible'))

function stateOf(p: Provider | null): { key: 'none' | 'ok' | 'bad' | 'untested'; label: string } {
  if (!p) return { key: 'none', label: 'Not set up' }
  if (p.reachable === true) return { key: 'ok', label: 'Connected' }
  if (p.reachable === false) return { key: 'bad', label: 'Could not connect' }
  return { key: 'untested', label: 'Not tested' }
}
// The server does not know the reader's time zone: it renders the date in UTC and the browser replaces it once mounted.
const mounted = ref(false)
onMounted(() => { mounted.value = true })
const when = (d: string | null) => (!d ? '' : mounted.value ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : `${d.slice(0, 10)} UTC`)
function summary(p: Provider): string {
  const key = p.hasKey ? `Key ending in ${p.keyLast4}.` : p.kind === 'bedrock' ? '' : 'No key.'
  if (p.reachable === true) return `${key} Tested ${when(p.lastTestedAt)}. ${p.models.length} ${p.models.length === 1 ? 'model' : 'models'} available${p.kind === 'bedrock' ? ' in this region' : ' to this key'}.`
  if (p.reachable === false) return `${key} ${p.error ?? 'The provider did not answer.'}`
  return `${key} Test the connection to see which models ${p.kind === 'bedrock' ? 'this region offers' : 'this key can use'}.`
}

const busy = ref('')
const error = ref('')
const note = ref('')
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

// One key form is open at a time, inside its card.
const keyFor = ref('')
const keyText = ref('')
function openKey(id: string) { keyFor.value = id; keyText.value = '' }
const saveKey = (kind: Kind, existing: Provider | null) => run(`key:${kind}`, async () => {
  const p = existing
    ? await api<Provider>(`/api/providers/${existing.id}`, { method: 'PUT', body: { apiKey: keyText.value } })
    : await api<Provider>('/api/providers', { method: 'POST', body: { kind, apiKey: keyText.value } })
  keyFor.value = ''
  keyText.value = ''
  await api(`/api/providers/${p.id}/test`, { method: 'POST', body: {} })
})
const test = (p: Provider) => run(`test:${p.id}`, async () => { await api(`/api/providers/${p.id}/test`, { method: 'POST', body: {} }) })
const removing = ref<Provider | null>(null)
const removeOpen = ref(false)
function askRemove(p: Provider) { removing.value = p; removeOpen.value = true }
const remove = () => run('remove', async () => {
  if (removing.value) await api(`/api/providers/${removing.value.id}`, { method: 'DELETE' })
  removeOpen.value = false
})

const bedrockCard = ref<{ close: () => void } | null>(null)
const saveBedrock = (settings: BedrockSave) => run('bedrock', async () => {
  const { apiKey, ...aws } = settings
  const body = { aws, ...(apiKey ? { apiKey } : {}) }
  const p = bedrock.value
    ? await api<Provider>(`/api/providers/${bedrock.value.id}`, { method: 'PUT', body })
    : await api<Provider>('/api/providers', { method: 'POST', body: { kind: 'bedrock', ...body } })
  bedrockCard.value?.close()
  await api(`/api/providers/${p.id}/test`, { method: 'POST', body: {} })
})

const endpoint = reactive({ name: '', baseUrl: '', apiKey: '' })
const saveEndpoint = () => run('endpoint', async () => {
  const p = await api<Provider>('/api/providers', { method: 'POST', body: { kind: 'openai_compatible', name: endpoint.name, baseUrl: endpoint.baseUrl, ...(endpoint.apiKey ? { apiKey: endpoint.apiKey } : {}) } })
  Object.assign(endpoint, { name: '', baseUrl: '', apiKey: '' })
  await api(`/api/providers/${p.id}/test`, { method: 'POST', body: {} })
})

// Jobs. The picker lists only models the saved keys can use, grouped by provider.
const JOBS: Record<Role['role'], { label: string; does: string }> = {
  profile: { label: 'Profile', does: 'Maps the repository and drafts the system profile.' },
  assess: { label: 'Assess', does: 'Checks each rule against the code and cites evidence.' },
  verify: { label: 'Verify', does: 'Challenges each Open and Not a finding proposal.' },
  fix: { label: 'Fix', does: 'Drafts code changes for open findings.' },
}
const SEP = '\u0000'
const modelOptions = computed(() => [
  { value: 'none', label: 'No model' },
  ...providers.value.flatMap((p) => p.models.map((m) => ({ value: `${p.id}${SEP}${m}`, label: m, group: p.name }))),
])
const chosen = (r: Role) => (r.providerConfigId && r.modelId && r.available !== false ? `${r.providerConfigId}${SEP}${r.modelId}` : 'none')
const setRole = (r: Role, value: string) => run(`role:${r.role}`, async () => {
  if (value === chosen(r)) return
  const [providerConfigId, modelId] = value === 'none' || !value ? [null, undefined] : value.split(SEP)
  await api('/api/model-roles', { method: 'PUT', body: { role: r.role, providerConfigId, ...(modelId ? { modelId } : {}) } })
  if (modelId) note.value = `${JOBS[r.role].label} now uses ${modelId}. It was tested with two small calls before being saved.`
})
const anyModels = computed(() => providers.value.some((p) => p.models.length))

const s = data.value?.settings
const limits = reactive({ budget: String(s?.defaultTokenBudget ?? 2_000_000), workers: String(s?.workerCount ?? 4), globs: (s?.exclusionGlobs ?? []).join(', ') })
const limitsSaved = ref(false)
const saveLimits = () => run('limits', async () => {
  limitsSaved.value = false
  await api('/api/settings', { method: 'PUT', body: {
    defaultTokenBudget: Number(limits.budget.replaceAll(',', '')),
    workerCount: Number(limits.workers),
    exclusionGlobs: limits.globs.split(',').map((g) => g.trim()).filter(Boolean),
  } })
  limitsSaved.value = true
})
</script>

<template>
  <div>
    <p class="lede muted">Bring your own model. Keys are encrypted on the server and are never shown again after you save them.</p>
    <p v-if="error" class="notice error-text" role="alert">{{ error }}</p>
    <p v-if="note" class="notice" role="status">{{ note }}</p>

    <div class="cards">
      <section v-for="h in hosted" :key="h.kind" class="panel card" :aria-label="h.name">
        <div class="card-head"><h2>{{ h.name }}</h2><span class="state" :data-state="stateOf(h.provider).key">{{ stateOf(h.provider).label }}</span></div>
        <p class="muted">{{ h.provider ? summary(h.provider) : h.blurb }}</p>
        <form v-if="keyFor === h.kind" class="key-form" @submit.prevent="saveKey(h.kind, h.provider)">
          <GhostField class="field">
            <GhostFieldLabel>{{ h.name }} API key</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="keyText" class="input" type="password" autocomplete="off" required /></GhostFieldControl>
          </GhostField>
          <div class="actions">
            <GhostButton type="submit" class="btn" data-variant="primary" :loading="busy === `key:${h.kind}`">Save key</GhostButton>
            <GhostButton type="button" class="btn" @click="keyFor = ''">Cancel</GhostButton>
          </div>
        </form>
        <div v-else class="actions foot">
          <GhostButton class="btn" @click="openKey(h.kind)">{{ h.provider ? 'Replace key' : 'Add key' }}</GhostButton>
          <template v-if="h.provider">
            <GhostButton class="btn" :loading="busy === `test:${h.provider.id}`" @click="test(h.provider)">Test connection</GhostButton>
            <GhostButton class="btn" @click="askRemove(h.provider)">Remove</GhostButton>
          </template>
        </div>
      </section>

      <BedrockCard ref="bedrockCard" :provider="bedrock" :state="stateOf(bedrock)" :summary="bedrock ? summary(bedrock) : ''" :busy="busy" @save="saveBedrock" @test="bedrock && test(bedrock)" @remove="bedrock && askRemove(bedrock)" />

      <section v-for="p in endpoints" :key="p.id" class="panel card" :aria-label="p.name">
        <div class="card-head"><h2>{{ p.name }}</h2><span class="state" :data-state="stateOf(p).key">{{ stateOf(p).label }}</span></div>
        <p class="muted"><span class="mono">{{ p.baseUrl }}</span>. {{ summary(p) }}</p>
        <div class="actions foot">
          <GhostButton class="btn" :loading="busy === `test:${p.id}`" @click="test(p)">Test connection</GhostButton>
          <GhostButton class="btn" @click="askRemove(p)">Remove</GhostButton>
        </div>
      </section>
    </div>

    <div class="split">
      <section class="panel" aria-labelledby="jobs-h">
        <h2 id="jobs-h">Which model does which job</h2>
        <p v-if="!anyModels" class="muted">Add a provider and test it. Its models then appear here.</p>
        <table class="plain jobs">
          <thead><tr><th>Job</th><th>What it does</th><th>Model</th></tr></thead>
          <tbody>
            <tr v-for="r in roles" :key="r.role">
              <td class="job">{{ JOBS[r.role].label }}</td>
              <td>{{ JOBS[r.role].does }}</td>
              <td>
                <AppSelect :model-value="chosen(r)" :options="modelOptions" :label="`Model for ${JOBS[r.role].label}`" placeholder="No model" :disabled="!anyModels || busy === `role:${r.role}`" @update:model-value="(v) => setRole(r, v)" />
                <span v-if="busy === `role:${r.role}`" class="muted small" role="status">Testing the model…</span>
                <span v-else-if="r.modelId && r.available === false" class="small error-text" role="status">Needs attention: the saved key can no longer use {{ r.modelId }}. Choose another model; scans cannot start until you do.</span>
                <span v-else-if="r.modelId && r.structuredOutput === false" class="muted small">No structured output: answers are parsed from text and retried when they do not parse.</span>
              </td>
            </tr>
          </tbody>
        </table>
        <p class="muted small">Only models the saved keys can use are listed, read from each provider's own list. Choosing a model tests it with two very small calls; a model that cannot call tools is refused. If a provider lists a model but later refuses it for this key, the model is removed from the list.</p>
      </section>

      <section class="panel stack" aria-labelledby="endpoint-h">
        <h2 id="endpoint-h">Add an OpenAI-compatible endpoint</h2>
        <p class="muted">Any server that speaks the OpenAI chat API, such as vLLM or Ollama, for open-weight models you host.</p>
        <form class="stack" @submit.prevent="saveEndpoint">
          <GhostField class="field">
            <GhostFieldLabel>Name</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="endpoint.name" class="input" maxlength="80" placeholder="Lab vLLM" required /></GhostFieldControl>
          </GhostField>
          <GhostField class="field">
            <GhostFieldLabel>Base URL</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="endpoint.baseUrl" class="input" type="url" placeholder="https://llm.example.mil/v1" required /></GhostFieldControl>
          </GhostField>
          <GhostField class="field">
            <GhostFieldLabel>API key, if the server needs one</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="endpoint.apiKey" class="input" type="password" autocomplete="off" /></GhostFieldControl>
          </GhostField>
          <div class="actions"><GhostButton type="submit" class="btn" data-variant="primary" :loading="busy === 'endpoint'">Save and test endpoint</GhostButton></div>
        </form>
      </section>
    </div>

    <section class="panel stack" aria-labelledby="limits-h">
      <h2 id="limits-h">Limits and data handling</h2>
      <form class="stack" @submit.prevent="saveLimits">
        <div class="limits">
          <GhostField class="field">
            <GhostFieldLabel>Token budget for one scan</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="limits.budget" class="input" inputmode="numeric" /></GhostFieldControl>
          </GhostField>
          <GhostField class="field">
            <GhostFieldLabel>Workers at once (1 to 16)</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="limits.workers" class="input" inputmode="numeric" /></GhostFieldControl>
          </GhostField>
          <GhostField class="field">
            <GhostFieldLabel>Never send files that match</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="limits.globs" class="input" placeholder=".env*, **/secrets/**, *.pem" /></GhostFieldControl>
          </GhostField>
        </div>
        <div class="actions">
          <GhostButton type="submit" class="btn" data-variant="primary" :loading="busy === 'limits'">Save limits</GhostButton>
          <span v-if="limitsSaved" class="muted" role="status">Saved.</span>
        </div>
      </form>
      <p class="muted small">Scans send source code to the provider you pick. For code that cannot leave your network, use an OpenAI-compatible endpoint you host.</p>
    </section>

    <ConfirmDialog v-model:open="removeOpen" :title="`Remove ${removing?.name ?? 'provider'}`" confirm-label="Remove provider" danger :busy="busy === 'remove'" @confirm="remove">
      <p>Its key is deleted and any job that uses one of its models is left with no model. Scans cannot start until another model is chosen.</p>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.lede { margin: 0 0 16px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; margin-bottom: 20px; }
.card { display: flex; flex-direction: column; gap: 10px; margin: 0; }
.card + .card { margin-top: 0; }
.card-head { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: baseline; justify-content: space-between; }
.card-head h2 { margin: 0; }
.card p { margin: 0; overflow-wrap: anywhere; }
.foot { margin-top: auto; padding-top: 6px; }
.key-form { display: grid; gap: 10px; margin-top: auto; }
.key-form .input { width: 100%; box-sizing: border-box; }
.state { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; white-space: nowrap; }
.state::before { content: ''; width: 9px; height: 9px; box-sizing: border-box; border: 1.5px solid var(--astra-nr); border-radius: 2px; }
.state[data-state='ok'] { color: var(--astra-naf-text); }
.state[data-state='ok']::before { background: var(--astra-naf); border-color: var(--astra-naf); border-radius: 50%; }
.state[data-state='bad'] { color: var(--astra-open-text); }
.state[data-state='bad']::before { background: var(--astra-open); border-color: var(--astra-open); }
.split { display: grid; grid-template-columns: minmax(0, 3fr) minmax(280px, 2fr); gap: 20px; align-items: start; margin-bottom: 20px; }
.split .panel { margin: 0; }
.split .input, .limits .input { width: 100%; box-sizing: border-box; }
.jobs td { vertical-align: top; }
.job { font-weight: 600; white-space: nowrap; }
.small { font-size: 13px; display: block; margin-top: 4px; }
.limits { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
@media (max-width: 1000px) { .split { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 640px) {
  .jobs thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .jobs, .jobs tbody, .jobs tr, .jobs td { display: block; }
  .jobs td { padding: 0; border: 0; }
  .jobs tr { display: grid; gap: 4px; padding: 10px 0; border-bottom: 1px solid var(--astra-line); }
}
</style>

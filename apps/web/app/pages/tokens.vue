<script setup lang="ts">
/** A person's own API tokens, for a coding agent that reads the checklist and proposes answers (spec 12.2). */
interface Token { id: string; name: string; hint: string; createdAt: string; expiresAt: string; lastUsedAt: string | null }
useHead({ title: 'API tokens' })
const api = useApi()
const { when, mounted } = useWhen()

const { data: tokens, refresh } = await useFetch<Token[]>('/api/tokens', { default: () => [] })

const name = ref('')
const days = ref('90')
const dayOptions = [{ value: '30', label: '30 days' }, { value: '90', label: '90 days' }, { value: '365', label: 'One year' }]
const busy = ref(false)
const error = ref('')
const made = ref<{ name: string; token: string } | null>(null)
const copied = ref(false)
const origin = ref('https://astra.example.org')
onMounted(() => { origin.value = window.location.origin })

async function create() {
  if (!name.value.trim()) { error.value = 'Give the token a name, such as the computer or agent that will use it.'; return }
  busy.value = true
  error.value = ''
  copied.value = false
  try {
    made.value = await api<{ name: string; token: string }>('/api/tokens', { method: 'POST', body: { name: name.value.trim(), expiresInDays: Number(days.value) } })
    name.value = ''
    await refresh()
  } catch (e) { error.value = errorText(e) } finally { busy.value = false }
}
async function copy() {
  if (!made.value) return
  try { await navigator.clipboard.writeText(made.value.token); copied.value = true } catch { copied.value = false }
}

const revoking = ref<Token | null>(null)
const revokeOpen = ref(false)
const revokeBusy = ref(false)
function askRevoke(t: Token) { revoking.value = t; revokeOpen.value = true }
async function revoke() {
  if (!revoking.value) return
  revokeBusy.value = true
  try {
    await api(`/api/tokens/${revoking.value.id}`, { method: 'DELETE' })
    if (made.value?.token.endsWith(revoking.value.hint)) made.value = null
    await refresh()
  } catch (e) { error.value = errorText(e) } finally { revokeBusy.value = false; revokeOpen.value = false }
}
const config = computed(() => JSON.stringify({ mcpServers: { astra: { command: 'node', args: ['/path/to/astra-mcp.mjs'], env: { ASTRA_URL: origin.value, ASTRA_TOKEN: 'astra_...' } } } }, null, 2))
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>API tokens</h1>
        <p class="lede">Lets a coding agent read your checklists and propose answers as you. It cannot accept a proposal or set a status.</p>
      </div>
    </div>

    <div v-if="made" class="panel made" role="status">
      <h2>Copy the token for "{{ made.name }}" now</h2>
      <p>Copy it now. It is not shown again.</p>
      <div class="row tight">
        <input class="input mono token" readonly :value="made.token" aria-label="The new token" @focus="($event.target as HTMLInputElement).select()">
        <GhostButton class="btn" data-variant="primary" @click="copy">{{ copied ? 'Copied' : 'Copy token' }}</GhostButton>
        <GhostButton class="btn" @click="made = null">Done</GhostButton>
      </div>
    </div>

    <section class="panel" aria-labelledby="new-h">
      <h2 id="new-h">Make a token</h2>
      <form class="row new" @submit.prevent="create">
        <div class="field grow">
          <label for="token-name">Name</label>
          <input id="token-name" v-model="name" class="input" maxlength="60" placeholder="Work laptop, Claude Code" autocomplete="off">
        </div>
        <AppSelect v-model="days" :options="dayOptions" label="Stops working after" />
        <GhostButton class="btn" data-variant="primary" type="submit" :loading="busy">Make token</GhostButton>
      </form>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    </section>

    <section class="panel" aria-labelledby="list-h">
      <h2 id="list-h">Your tokens</h2>
      <p v-if="tokens.length === 0" class="muted">You have no tokens.</p>
      <div v-else class="table-scroll">
        <table class="plain">
          <thead><tr><th>Name</th><th>Token</th><th>Made</th><th>Last used</th><th>Expires</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            <tr v-for="t in tokens" :key="t.id">
              <th scope="row">{{ t.name }}</th>
              <td class="mono"><span aria-hidden="true">{{ maskedToken(t.hint) }}</span><span class="visually-hidden">ends in {{ t.hint }}</span></td>
              <td>{{ when(t.createdAt) }}</td>
              <td>{{ t.lastUsedAt ? when(t.lastUsedAt) : 'Never' }}</td>
              <td><template v-if="mounted">{{ expiresIn(t.expiresAt, Date.now()) }}<span class="muted exact">{{ when(t.expiresAt) }}</span></template><template v-else>{{ when(t.expiresAt) }}</template></td>
              <td class="right"><GhostButton class="btn" data-size="sm" @click="askRevoke(t)">Revoke<span class="visually-hidden"> {{ t.name }}</span></GhostButton></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="panel" aria-labelledby="use-h">
      <h2 id="use-h">Connect a coding agent</h2>
      <p class="how">Build the MCP server once with <code>pnpm --filter @astra/mcp build</code>, then register it with your agent:</p>
      <pre class="config" tabindex="0" aria-label="Example agent configuration"><code>{{ config }}</code></pre>
      <p class="how muted">Keep the token out of files you commit. Every citation is checked against the code, and a reviewer decides.</p>
    </section>

    <LazyConfirmDialog v-if="revokeOpen" v-model:open="revokeOpen" :title="`Revoke the token ${revoking?.name ?? ''}?`" confirm-label="Revoke" :busy="revokeBusy" danger @confirm="revoke">
      Anything using it stops working at once. This cannot be undone, but you can make a new token.
    </LazyConfirmDialog>
  </div>
</template>

<style scoped>
.exact { display: block; font-size: 12px; }
.made { margin-bottom: 20px; border-color: var(--astra-accent); }
.made p { margin: 0 0 10px; }
.token { flex: 1 1 320px; }
.new { align-items: end; }
.grow { flex: 1 1 240px; }
.how { max-width: 78ch; margin: 0 0 10px; }
.config { margin: 0 0 10px; padding: 12px; border: 1px solid var(--astra-line); border-radius: var(--astra-radius-control); background: var(--astra-ground); overflow-x: auto; }
td.right { text-align: right; }
</style>

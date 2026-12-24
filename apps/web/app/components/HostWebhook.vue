<script setup lang="ts">
/** The address and secret an admin gives the code host when a webhook has to be added by hand. */
const props = defineProps<{ hostId: string; kind: string }>()
const api = useApi()
interface Details { url: string; secret: string; hasSigningToken: boolean; managedByApp: boolean }
const details = ref<Details | null>(null)
const error = ref('')
const busy = ref(false)
const token = ref('')
const shown = ref(false)
onMounted(async () => {
  try {
    details.value = await api<Details>(`/api/admin/code-hosts/${props.hostId}/webhook`)
  } catch (e) {
    error.value = errorText(e)
  }
})
async function saveToken(value: string) {
  busy.value = true
  error.value = ''
  try {
    details.value = await api<Details>(`/api/admin/code-hosts/${props.hostId}/webhook`, { method: 'PUT', body: { signingToken: value } })
    token.value = ''
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="hook stack">
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    <p v-if="!details && !error" class="muted" role="status">Loading the webhook details.</p>
    <template v-else-if="details?.managedByApp">
      <p class="muted">A GitHub App sends its events to the address in the App's own settings: <span class="mono">{{ details.url }}</span>. There is nothing to add per repository.</p>
    </template>
    <template v-else-if="details">
      <p class="muted">
        ASTRA adds this webhook itself when its token is allowed to. When it is not, add a webhook on each repository by hand with these two values, for
        {{ kind === 'gitlab' ? 'push events and merge request events' : 'the events "Pushes" and "Pull requests", with content type application/json' }}.
      </p>
      <dl>
        <dt>Address</dt><dd class="mono">{{ details.url }}</dd>
        <dt>{{ kind === 'gitlab' ? 'Secret token' : 'Secret' }}</dt>
        <dd><span class="mono">{{ shown ? details.secret : '••••••••••••••••' }}</span> <GhostButton class="btn" data-size="sm" :aria-pressed="shown" @click="shown = !shown">{{ shown ? 'Hide' : 'Show' }}</GhostButton></dd>
      </dl>
      <form v-if="kind === 'gitlab'" class="row" @submit.prevent="saveToken(token)">
        <GhostField class="field grow">
          <GhostFieldLabel>Signing token from GitLab (optional)</GhostFieldLabel>
          <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="token" class="input wide" type="password" autocomplete="off" placeholder="whsec_..." /></GhostFieldControl>
          <GhostFieldDescription>
            {{ details.hasSigningToken ? 'A signing token is saved: every delivery must carry a valid signature, and the secret token alone is refused.' : 'Newer GitLab versions show a signing token for a webhook. Paste it here and deliveries are checked by signature instead of the plain secret.' }}
          </GhostFieldDescription>
        </GhostField>
        <GhostButton type="submit" class="btn" :loading="busy" :disabled="!token.trim()">Save signing token</GhostButton>
        <GhostButton v-if="details.hasSigningToken" type="button" class="btn" :disabled="busy" @click="saveToken('')">Remove it</GhostButton>
      </form>
    </template>
  </div>
</template>

<style scoped>
.hook { border-top: 1px solid var(--astra-line); padding-top: 12px; }
dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 14px; margin: 0; align-items: center; }
dt { color: var(--astra-muted); }
dd { margin: 0; overflow-wrap: anywhere; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
</style>

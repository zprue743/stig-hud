<script setup lang="ts">
import { computed, ref } from 'vue'

/** The Amazon Bedrock card on the AI providers screen: where it is, and how ASTRA signs in to AWS. */
export interface AwsView { region: string; auth: 'default_chain' | 'access_key' | 'api_key'; accessKeyId: string | null; endpoint: string | null; fips: boolean }
export interface BedrockProvider { id: string; hasKey: boolean; keyLast4: string | null; aws: AwsView | null }
export interface BedrockSave { region: string; auth: AwsView['auth']; accessKeyId?: string; secretAccessKey?: string; endpoint?: string; fips: boolean; apiKey?: string }

const props = defineProps<{ provider: BedrockProvider | null; state: { key: string; label: string }; summary: string; busy: string }>()
const emit = defineEmits<{ save: [settings: BedrockSave]; test: []; remove: [] }>()

const open = ref(false)
defineExpose({ close: () => { open.value = false } })

const where = computed(() => {
  const a = props.provider?.aws
  if (!a) return ''
  const how = { default_chain: "this server's AWS identity", access_key: `access key ${a.accessKeyId ?? ''}`.trim(), api_key: 'a Bedrock API key' }[a.auth]
  return `${a.region}${a.fips ? ', FIPS endpoints' : ''}${a.endpoint ? `, through ${a.endpoint}` : ''}. Signs in with ${how}.`
})
</script>

<template>
  <section class="panel card bedrock" :data-open="open || undefined" aria-label="Amazon Bedrock">
    <div class="card-head"><h2>Amazon Bedrock</h2><span class="state" :data-state="state.key">{{ state.label }}</span></div>
    <p v-if="!provider" class="muted">Use models in your own AWS account. No key is needed when this server has an AWS identity.</p>
    <p v-else class="muted">{{ where }} {{ summary }}</p>

    <LazyBedrockForm v-if="open" :provider="provider" :busy="busy" @save="(v: BedrockSave) => emit('save', v)" @cancel="open = false" />
    <div v-else class="actions foot">
      <GhostButton class="btn" @click="open = true">{{ provider ? 'Change' : 'Set up' }}</GhostButton>
      <template v-if="provider">
        <GhostButton class="btn" :loading="busy === `test:${provider.id}`" @click="emit('test')">Test connection</GhostButton>
        <GhostButton class="btn" @click="emit('remove')">Remove</GhostButton>
      </template>
    </div>
  </section>
</template>

<style scoped>
.card { display: flex; flex-direction: column; gap: 10px; margin: 0; }
.card-head { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: baseline; justify-content: space-between; }
.card-head h2 { margin: 0; }
.card p { margin: 0; overflow-wrap: anywhere; }
.foot { margin-top: auto; padding-top: 6px; }
/* The form has up to five fields, so the open card takes the whole row instead of stretching its neighbours. */
.bedrock[data-open] { grid-column: 1 / -1; }
.state { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; white-space: nowrap; }
.state::before { content: ''; width: 9px; height: 9px; box-sizing: border-box; border: 1.5px solid var(--astra-nr); border-radius: 2px; }
.state[data-state='ok'] { color: var(--astra-naf-text); }
.state[data-state='ok']::before { background: var(--astra-naf); border-color: var(--astra-naf); border-radius: 50%; }
.state[data-state='bad'] { color: var(--astra-open-text); }
.state[data-state='bad']::before { background: var(--astra-open); border-color: var(--astra-open); }
</style>

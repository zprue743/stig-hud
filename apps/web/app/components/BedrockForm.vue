<script setup lang="ts">
import { computed, reactive } from 'vue'
import type { AwsView, BedrockProvider, BedrockSave } from './BedrockCard.vue'

/** The settings form of the Amazon Bedrock card. Loaded only when the card is opened. */
const props = defineProps<{ provider: BedrockProvider | null; busy: string }>()
const emit = defineEmits<{ save: [settings: BedrockSave]; cancel: [] }>()

const SIGN_IN = [
  { value: 'default_chain', label: "This server's AWS identity" },
  { value: 'access_key', label: 'An access key' },
  { value: 'api_key', label: 'A Bedrock API key' },
]
const HELP: Record<AwsView['auth'], string> = {
  default_chain: 'Nothing is stored. ASTRA uses the role given to its pod or instance, or the standard AWS environment variables.',
  access_key: 'The secret access key is encrypted on the server and never shown again.',
  api_key: 'The key is encrypted on the server and never shown again.',
}

const a = props.provider?.aws
const form = reactive({ region: a?.region ?? '', auth: (a?.auth ?? 'default_chain') as AwsView['auth'], accessKeyId: a?.accessKeyId ?? '', secret: '', endpoint: a?.endpoint ?? '', fips: a?.fips ?? false })
/** A stored secret can be kept by leaving the field empty, as long as the way of signing in is the same. */
const keeps = computed(() => !!props.provider?.hasKey && props.provider.aws?.auth === form.auth)
function save() {
  emit('save', {
    region: form.region.trim(), auth: form.auth, fips: form.fips,
    ...(form.endpoint.trim() ? { endpoint: form.endpoint.trim() } : {}),
    ...(form.auth === 'access_key' ? { accessKeyId: form.accessKeyId.trim(), ...(form.secret ? { secretAccessKey: form.secret } : {}) } : {}),
    ...(form.auth === 'api_key' && form.secret ? { apiKey: form.secret } : {}),
  })
}
</script>

<template>
  <form class="key-form" @submit.prevent="save">
    <div class="fields">
      <GhostField class="field">
        <GhostFieldLabel>AWS region</GhostFieldLabel>
        <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="form.region" class="input mono" placeholder="us-east-1" autocomplete="off" required /></GhostFieldControl>
      </GhostField>
      <div class="field">
        <span class="label" aria-hidden="true">How ASTRA signs in to AWS</span>
        <AppSelect v-model="form.auth" :options="SIGN_IN" label="How ASTRA signs in to AWS" />
        <span class="muted small">{{ HELP[form.auth] }}</span>
      </div>
      <template v-if="form.auth === 'access_key'">
        <GhostField class="field">
          <GhostFieldLabel>Access key ID</GhostFieldLabel>
          <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="form.accessKeyId" class="input mono" autocomplete="off" required /></GhostFieldControl>
        </GhostField>
        <GhostField class="field">
          <GhostFieldLabel>Secret access key</GhostFieldLabel>
          <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="form.secret" class="input" type="password" autocomplete="off" :required="!keeps" :placeholder="keeps ? 'Leave empty to keep the saved one' : ''" /></GhostFieldControl>
        </GhostField>
      </template>
      <GhostField v-if="form.auth === 'api_key'" class="field">
        <GhostFieldLabel>Bedrock API key</GhostFieldLabel>
        <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="form.secret" class="input" type="password" autocomplete="off" :required="!keeps" :placeholder="keeps ? 'Leave empty to keep the saved one' : ''" /></GhostFieldControl>
      </GhostField>
      <GhostField class="field">
        <GhostFieldLabel>Private endpoint host (optional)</GhostFieldLabel>
        <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="form.endpoint" class="input mono" autocomplete="off" placeholder="vpce-0abc.bedrock-runtime.us-east-1.vpce.amazonaws.com" /></GhostFieldControl>
      </GhostField>
    </div>
    <label class="fips"><GhostCheckbox v-model="form.fips" aria-label="Use FIPS endpoints" /> <span aria-hidden="true">Use FIPS endpoints</span></label>
    <div class="actions">
      <GhostButton type="submit" class="btn" data-variant="primary" :loading="busy === 'bedrock'">Save</GhostButton>
      <GhostButton type="button" class="btn" @click="emit('cancel')">Cancel</GhostButton>
    </div>
  </form>
</template>

<style scoped>
.key-form { display: grid; gap: 12px; margin-top: auto; }
.key-form .input { width: 100%; box-sizing: border-box; }
.fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px 16px; align-items: start; }
.field { display: grid; gap: 4px; }
.label { font-size: 13px; font-weight: 600; }
.small { font-size: 13px; }
.fips { display: inline-flex; align-items: center; gap: 8px; }
</style>

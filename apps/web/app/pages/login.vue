<script setup lang="ts">
definePageMeta({ layout: 'plain' })
useHead({ title: 'Sign in' })

const { boot } = useSession()
const route = useRoute()
const login = ref('')
const busy = ref(false)
const error = ref(typeof route.query.error === 'string' ? route.query.error : '')

const provider = computed(() => (boot.value?.authMode === 'oidc' ? { href: '/auth/oidc', label: 'Sign in with your organization account' } : { href: '/auth/github', label: 'Sign in with GitHub' }))

async function devSignIn() {
  busy.value = true
  error.value = ''
  try {
    await $fetch('/auth/dev', { method: 'POST', body: { login: login.value.trim() } })
    await navigateTo('/', { external: true })
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="panel card" aria-labelledby="signin-h">
    <p class="brand">ASTRA</p>
    <h1 id="signin-h">Sign in</h1>
    <p class="muted">Application Security Tracking, Remediation and Audit.</p>

    <p v-if="error" class="notice error-text" role="alert">{{ error }}</p>

    <template v-if="boot?.authMode === 'dev'">
      <p class="notice">Development sign-in is on. Anyone who can open this page can sign in by typing a name. The first person to sign in becomes the admin.</p>
      <form class="stack" @submit.prevent="devSignIn">
        <GhostField class="field">
          <GhostFieldLabel>Name</GhostFieldLabel>
          <GhostFieldControl v-slot="field">
            <GhostInput v-bind="field" v-model="login" class="input" required autocomplete="username" />
          </GhostFieldControl>
        </GhostField>
        <div><GhostButton type="submit" class="btn" data-variant="primary" :loading="busy">Sign in</GhostButton></div>
      </form>
    </template>
    <template v-else-if="boot?.signInReady">
      <div><a class="btn" data-variant="primary" :href="provider.href">{{ provider.label }}</a></div>
      <p class="muted small">ASTRA has no passwords of its own. Access is given by an ASTRA admin or a team lead.</p>
    </template>
    <p v-else class="notice">Sign-in is not set up yet. The person who runs this installation needs to set the sign-in values listed in the deployment guide.</p>
  </section>
</template>

<style scoped>
.card { width: min(420px, 100%); display: grid; gap: 14px; padding: 28px; }
.brand { font-weight: 700; letter-spacing: 0.02em; }
.small { font-size: 13px; }
</style>

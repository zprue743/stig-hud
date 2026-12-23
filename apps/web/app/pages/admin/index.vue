<script setup lang="ts">
useHead({ title: 'Setup' })
const { data: teams } = await useFetch('/api/admin/teams', { default: () => [] })
const { data: people } = await useFetch('/api/admin/people', { default: () => [] })
const { data: library } = await useFetch('/api/library')
const { data: settings } = await useFetch('/api/settings')

const steps = computed(() => [
  { done: (library.value?.versions.length ?? 0) > 0, label: 'STIG content is loaded', detail: library.value?.versions.length ? `${library.value.versions.length} release(s) in the library.` : 'Upload a STIG zip in the STIG library.', to: '/library' },
  { done: teams.value.some((t) => !t.archivedAt), label: 'Create the first team', detail: 'A team owns repositories. People see only their own teams.', to: '/admin/teams' },
  { done: teams.value.some((t) => t.repositoryCount > 0), label: 'Add a repository', detail: 'Add one to track by hand now. Connecting GitHub or GitLab comes with the code host settings.', to: '/' },
  { done: people.value.length > 1, label: 'Give other people access', detail: settings.value?.authMode === 'oidc' ? 'Map identity-provider groups to roles.' : 'Invite people from a team\'s page.', to: settings.value?.authMode === 'oidc' ? '/admin/mappings' : '/admin/teams' },
  { done: settings.value?.marking?.preset !== undefined || settings.value?.markingLocked === true, label: 'Check the marking banner', detail: `It currently reads "${settings.value?.effectiveMarking.text ?? ''}".`, to: '/admin/settings' },
])
</script>

<template>
  <section class="panel" aria-labelledby="setup-h">
    <h2 id="setup-h">Getting this installation ready</h2>
    <p class="muted">Each step can be done in any order, or skipped and found again here.</p>
    <ol class="steps">
      <li v-for="s in steps" :key="s.label" :data-done="s.done">
        <span class="mark" aria-hidden="true">{{ s.done ? '✓' : '' }}</span>
        <div>
          <NuxtLink :to="s.to" class="step-title">{{ s.label }}</NuxtLink>
          <span class="visually-hidden">{{ s.done ? ' (done)' : ' (to do)' }}</span>
          <p class="muted">{{ s.detail }}</p>
        </div>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.steps { list-style: none; margin: 14px 0 0; padding: 0; display: grid; gap: 12px; }
.steps li { display: grid; grid-template-columns: 24px 1fr; gap: 10px; align-items: start; }
.mark { width: 22px; height: 22px; border: 1.5px solid var(--astra-line-strong); border-radius: 50%; display: grid; place-items: center; font-size: 13px; }
li[data-done='true'] .mark { background: var(--astra-naf); border-color: var(--astra-naf); color: var(--astra-panel); }
.step-title { font-weight: 600; }
</style>

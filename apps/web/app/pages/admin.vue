<script setup lang="ts">
const links = [
  { to: '/admin', label: 'Setup' },
  { to: '/admin/teams', label: 'Teams' },
  { to: '/admin/people', label: 'People' },
  { to: '/admin/mappings', label: 'Group mappings' },
  { to: '/admin/repositories', label: 'Repositories' },
  { to: '/admin/access', label: 'Who can see what' },
  { to: '/admin/code-hosts', label: 'Code hosts' },
  { to: '/admin/providers', label: 'AI providers' },
  { to: '/admin/settings', label: 'Installation settings' },
  { to: '/admin/audit', label: 'Audit log' },
]
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>Admin</h1>
        <p class="lede">Teams, people and settings for this installation.</p>
      </div>
    </div>
    <nav class="subnav" aria-label="Admin sections">
      <NuxtLink v-for="l in links" :key="l.to" :to="l.to" class="subnav-link" :class="{ exact: l.to === '/admin' }">{{ l.label }}</NuxtLink>
    </nav>
    <NuxtPage />
  </div>
</template>

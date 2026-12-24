<script setup lang="ts">
import { resolveMarking } from '@astra/core'
import type { NavItem } from '../components/AppShell.vue'

useThemeMode()
const { boot, load, reportOnly } = useSession()
if (!boot.value) await load()
const api = useApi()
const route = useRoute()

const marking = computed(() => boot.value?.marking ?? resolveMarking({}))
const { data: repos } = await useFetch('/api/repositories', { key: 'repositories', default: () => [] })
const repoId = computed(() => (typeof route.params.repo === 'string' ? route.params.repo : ''))
const repoOptions = computed(() => (repos.value ?? []).map((r) => ({ value: r.id, label: r.fullPath, group: r.teamName })))
const current = computed(() => (repos.value ?? []).find((r) => r.id === repoId.value))

const nav = computed<NavItem[]>(() => {
  if (reportOnly.value) return [{ to: '/reporting', label: 'Reporting' }]
  const items: NavItem[] = [{ to: '/', label: 'Repositories' }]
  if (current.value) {
    const base = `/repos/${current.value.id}`
    const role = current.value.role
    if (role === 'report_reader') items.push({ to: `${base}/reporting`, label: 'Reporting' })
    else items.push({ to: base, label: 'Overview', exact: true }, { to: `${base}/checklist`, label: 'Checklist' }, { to: `${base}/scans`, label: 'Scans' }, { to: `${base}/fixes`, label: 'Fixes' }, { to: `${base}/reporting`, label: 'Reporting' })
  } else items.push({ to: '/reporting', label: 'Reporting' })
  return items
})
const footNav = computed<NavItem[]>(() => {
  if (reportOnly.value) return []
  const items: NavItem[] = [{ to: '/library', label: 'STIG library' }]
  for (const t of boot.value?.teams ?? []) if (t.role === 'lead' && !boot.value?.user?.isAdmin) items.push({ to: `/teams/${t.id}`, label: `Team: ${t.name}` })
  items.push({ to: '/tokens', label: 'API tokens' })
  if (boot.value?.user?.isAdmin) items.push({ to: '/admin', label: 'Admin' })
  return items
})

useLive(['settings.changed', 'repository.changed'], (e) => {
  if (e.type === 'settings.changed' && e.area !== 'banner' && e.area !== 'roles') return
  if (e.type !== 'repository.changed') void load()
  if (e.type !== 'settings.changed' || e.area === 'roles') void refreshNuxtData('repositories')
})

async function signOut() {
  await api('/auth/logout', { method: 'POST' })
  await navigateTo('/login', { external: true })
}
</script>

<template>
  <AppShell :marking="marking" :nav="nav" :foot-nav="footNav">
    <template #context>
      <AppSelect
        v-if="repoOptions.length && !reportOnly"
        :model-value="repoId"
        :options="repoOptions"
        label="Repository"
        placeholder="Choose a repository"
        size="sm"
        @update:model-value="(id) => navigateTo(`/repos/${id}`)"
      />
    </template>
    <template #rail>
      <div v-if="boot?.user" class="who">
        <span class="who-name">{{ boot.user.name || boot.user.login }}</span>
        <GhostButton class="btn" data-size="sm" @click="signOut">Sign out</GhostButton>
      </div>
    </template>
    <slot />
  </AppShell>
</template>

<style scoped>
.who { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-left: 10px; }
.who-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>

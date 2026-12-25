<script setup lang="ts">
import { resolveMarking } from '@astra/core/browser'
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

// What is being worked on now, kept current here for every page that shows it.
const { running, refresh: refreshRunning } = useRunning()
const reloadRunning = useBatched(() => refreshRunning())
useLive(['scan.progress', 'scan.finished', 'fix.changed'], reloadRunning)
const runs = (kind: 'scan' | 'fix') => running.value.filter((w) => w.kind === kind && w.repositoryId === repoId.value).length

const nav = computed<NavItem[]>(() => {
  if (reportOnly.value) return [{ to: '/reporting', label: 'Reporting', icon: 'reporting' }]
  const items: NavItem[] = [{ to: '/', label: 'Repositories', icon: 'repositories', running: running.value.filter((w) => w.repositoryId !== repoId.value).length }]
  if (current.value) {
    const base = `/repos/${current.value.id}`
    const role = current.value.role
    if (role === 'report_reader') items.push({ to: `${base}/reporting`, label: 'Reporting', icon: 'reporting' })
    else items.push({ to: base, label: 'Overview', icon: 'overview', exact: true }, { to: `${base}/checklist`, label: 'Checklist', icon: 'checklist' }, { to: `${base}/scans`, label: 'Scans', icon: 'scans', running: runs('scan') }, { to: `${base}/fixes`, label: 'Fixes', icon: 'fixes', running: runs('fix') }, { to: `${base}/reporting`, label: 'Reporting', icon: 'reporting' })
  } else items.push({ to: '/reporting', label: 'Reporting', icon: 'reporting' })
  return items
})
const footNav = computed<NavItem[]>(() => {
  if (reportOnly.value) return []
  const items: NavItem[] = [{ to: '/library', label: 'STIG library', icon: 'library' }]
  for (const t of boot.value?.teams ?? []) if (t.role === 'lead' && !boot.value?.user?.isAdmin) items.push({ to: `/teams/${t.id}`, label: `Team: ${t.name}`, icon: 'team' })
  items.push({ to: '/tokens', label: 'API tokens', icon: 'tokens' })
  if (boot.value?.user?.isAdmin) items.push({ to: '/admin', label: 'Admin', icon: 'admin' })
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
    <template #context="{ close }">
      <div v-if="repoOptions.length && !reportOnly" class="switch">
        <span class="switch-label">{{ current ? current.teamName : 'Repository' }}</span>
        <AppSelect
          :model-value="repoId"
          :options="repoOptions"
          label="Repository"
          placeholder="Choose a repository"
          size="sm"
          @update:model-value="(id) => { close(); navigateTo(`/repos/${id}`) }"
        />
      </div>
    </template>
    <template #rail>
      <div v-if="boot?.user" class="who">
        <GhostAvatar class="avatar" :name="boot.user.name || boot.user.login" />
        <span class="who-name">{{ boot.user.name || boot.user.login }}</span>
        <GhostButton class="icon-btn" aria-label="Sign out" title="Sign out" @click="signOut"><AppIcon name="signout" :size="16" /></GhostButton>
      </div>
    </template>
    <slot />
  </AppShell>
</template>

<style scoped>
.switch { display: grid; gap: 4px; }
.switch-label { color: var(--astra-muted); font-size: 12px; padding-left: 2px; }
.switch :deep(.app-select) { width: 100%; }
.who { display: flex; align-items: center; gap: 8px; padding: 0 8px; }
.avatar { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; border: 1px solid var(--astra-line-strong); font-size: 11px; font-weight: 600; overflow: hidden; }
.who-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.icon-btn { display: grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: 50%; background: transparent; color: var(--astra-muted); cursor: pointer; }
.icon-btn:hover { color: var(--astra-text); background: var(--astra-hover); }
@media (pointer: coarse) { .icon-btn { width: 44px; height: 44px; } }
</style>

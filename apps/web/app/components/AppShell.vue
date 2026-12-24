<script setup lang="ts">
import type { Marking } from '@astra/core'

export interface NavItem { to: string; label: string; count?: number; exact?: boolean }
defineProps<{ marking: Marking; nav: NavItem[]; footNav?: NavItem[] }>()

// Below 900 pixels the rail is replaced by a bar with a menu button; the menu closes when a link is followed.
const menuOpen = ref(false)
const route = useRoute()
watch(() => route.fullPath, () => { menuOpen.value = false })
</script>

<template>
  <div class="shell">
    <MarkingBanner :marking="marking" place="top" />
    <header class="bar">
      <NuxtLink to="/" class="name">ASTRA</NuxtLink>
      <GhostDrawer v-model:open="menuOpen" side="start">
        <GhostDrawerTrigger class="btn">Menu</GhostDrawerTrigger>
        <GhostDrawerOverlay class="menu-overlay" />
        <GhostDrawerContent class="menu">
          <GhostDrawerTitle class="visually-hidden">Menu</GhostDrawerTitle>
          <ShellRail :nav="nav" :foot-nav="footNav">
            <template #context><slot name="context" /></template>
            <template #rail><slot name="rail" /></template>
          </ShellRail>
          <GhostDrawerClose class="btn close">Close menu</GhostDrawerClose>
        </GhostDrawerContent>
      </GhostDrawer>
    </header>
    <div class="body">
      <aside class="rail">
        <ShellRail :nav="nav" :foot-nav="footNav">
          <template #context><slot name="context" /></template>
          <template #rail><slot name="rail" /></template>
        </ShellRail>
      </aside>
      <main id="main" class="content"><slot /></main>
    </div>
    <MarkingBanner :marking="marking" place="bottom" />
  </div>
</template>

<style scoped>
.shell { min-height: 100dvh; display: flex; flex-direction: column; }
.body { flex: 1; display: grid; grid-template-columns: var(--astra-rail-w) minmax(0, 1fr); }
.rail { background: var(--astra-rail); border-right: 1px solid var(--astra-line); padding: 20px 12px; display: flex; flex-direction: column; gap: 16px; }
.content { padding: 24px 28px 48px; min-width: 0; }
.bar { display: none; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 14px; background: var(--astra-rail); border-bottom: 1px solid var(--astra-line); }
.name { font-weight: 700; font-size: 16px; color: var(--astra-text); text-decoration: none; letter-spacing: 0.02em; }
.menu-overlay { position: fixed; inset: 0; z-index: 50; background: color-mix(in srgb, var(--astra-ground) 70%, transparent); }
.menu { position: fixed; inset-block: 0; left: 0; z-index: 51; box-sizing: border-box; width: min(300px, calc(100vw - 48px)); padding: 20px 12px; display: flex; flex-direction: column; gap: 16px; overflow-y: auto; background: var(--astra-rail); border-right: 1px solid var(--astra-line); }
.close { align-self: flex-start; margin-left: 10px; }
@media (max-width: 899px) {
  .body { grid-template-columns: minmax(0, 1fr); }
  .rail { display: none; }
  .bar { display: flex; }
  .content { padding: 16px 14px 40px; }
}
/* On paper there is no navigation: the page is the whole sheet. */
@media print {
  .body { display: block; }
  .rail, .bar { display: none; }
  .content { padding: 0; }
}
</style>

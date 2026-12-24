<script setup lang="ts">
import type { Marking } from '@astra/core'

import type { IconName } from './AppIcon.vue'

export interface NavItem { to: string; label: string; icon?: IconName; count?: number; /** Pieces of work under way behind this link. */ running?: number; exact?: boolean }

// Below 900 pixels the rail is replaced by a bar with a menu button; the menu closes when a link is followed.
const menuOpen = ref(false)
const route = useRoute()
const props = defineProps<{ marking: Marking; nav: NavItem[]; footNav?: NavItem[] }>()
const busy = computed(() => props.nav.reduce((n, i) => n + (i.running ?? 0), 0))
watch(() => route.fullPath, () => { menuOpen.value = false })
</script>

<template>
  <div class="shell" :style="{ '--astra-banner-h': marking.position === 'off' ? '0px' : '22px' }">
    <MarkingBanner :marking="marking" place="top" />
    <header class="bar">
      <NuxtLink to="/" class="name"><AppIcon name="star" :size="18" class="mark" />ASTRA</NuxtLink>
      <GhostDrawer v-model:open="menuOpen" side="start">
        <GhostDrawerTrigger class="btn"><GhostSpinner v-if="busy" class="spin" :label="`${busy} running`" />Menu</GhostDrawerTrigger>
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
/* The rail stays put while the page scrolls. It is only as tall as the screen, so the line beside it belongs to the content. */
.rail { padding: 22px 14px; display: flex; flex-direction: column; gap: 22px; position: sticky; top: 0; align-self: start; height: calc(100dvh - var(--astra-banner-h, 0px)); overflow-y: auto; }
.body { background: linear-gradient(to right, var(--astra-rail) var(--astra-rail-w), transparent var(--astra-rail-w)); }
.body::before { content: ''; grid-row: 1; grid-column: 1; justify-self: end; width: 1px; background: var(--astra-line); }
.rail, .content { grid-row: 1; }
.rail { grid-column: 1; }
.content { padding: 26px 32px 56px; min-width: 0; width: 100%; max-width: 1520px; margin-inline: auto; }
.bar { display: none; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 14px; background: var(--astra-rail); border-bottom: 1px solid var(--astra-line); }
.name { display: inline-flex; align-items: center; gap: 8px; font-family: var(--astra-display); font-weight: 500; font-size: 14px; color: var(--astra-text); text-decoration: none; letter-spacing: 0.22em; }
.mark, .spin { color: var(--astra-accent); }
.menu-overlay { position: fixed; inset: 0; z-index: 50; background: color-mix(in srgb, var(--astra-ground) 70%, transparent); }
.menu { position: fixed; inset-block: 0; left: 0; z-index: 51; box-sizing: border-box; width: min(300px, calc(100vw - 48px)); padding: 22px 14px; display: flex; flex-direction: column; gap: 22px; overflow-y: auto; background: var(--astra-panel-solid); border-right: 1px solid var(--astra-line); }
.close { align-self: flex-start; margin-left: 8px; }
@media (max-width: 899px) {
  .body { grid-template-columns: minmax(0, 1fr); }
  .rail, .body::before { display: none; }
  .body { background: none; }
  .bar { display: flex; }
  .content { padding: 16px 14px 40px; }
}
/* On paper there is no navigation: the page is the whole sheet. */
@media print {
  .body { display: block; }
  .rail, .bar, .body::before { display: none; }
  .body { background: none; }
  .content { padding: 0; max-width: none; }
}
</style>

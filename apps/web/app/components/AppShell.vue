<script setup lang="ts">
import type { Marking } from '@astra/core'

import type { IconName } from './AppIcon.vue'

export interface NavItem { to: string; label: string; icon?: IconName; count?: number; /** Pieces of work under way behind this link. */ running?: number; exact?: boolean }

const props = defineProps<{ marking: Marking; nav: NavItem[]; footNav?: NavItem[] }>()
const busy = computed(() => props.nav.reduce((n, i) => n + (i.running ?? 0), 0))
</script>

<template>
  <!-- Below 900 pixels the rail is replaced by a bar with a menu button. The media queries below repeat this width. -->
  <GhostNavigationShell class="shell" breakpoint="900px" :style="{ '--astra-banner-h': marking.position === 'off' ? '0px' : '22px' }">
    <MarkingBanner :marking="marking" place="top" />
    <header class="bar">
      <NuxtLink to="/" class="name"><AstraMark :size="22" />ASTRA</NuxtLink>
      <GhostNavigationShellTrigger class="btn"><GhostSpinner v-if="busy" class="spin" :label="`${busy} running`" />Menu</GhostNavigationShellTrigger>
    </header>
    <div class="body">
      <GhostNavigationShellPanel v-slot="{ close }" class="rail" label="Main" close-label="Close menu">
        <ShellRail :nav="nav" :foot-nav="footNav">
          <template #context><slot name="context" :close="close" /></template>
          <template #rail><slot name="rail" /></template>
        </ShellRail>
      </GhostNavigationShellPanel>
      <GhostNavigationShellContent id="main" as="main" class="content"><slot /></GhostNavigationShellContent>
    </div>
    <MarkingBanner :marking="marking" place="bottom" />
  </GhostNavigationShell>
</template>

<style scoped>
.shell { min-height: 100dvh; display: flex; flex-direction: column; }
.body { flex: 1; display: grid; grid-template-columns: var(--astra-rail-w) minmax(0, 1fr); }
/* The rail stays put while the page scrolls. It is only as tall as the screen, so the line beside it belongs to the content. */
.rail { display: flex; flex-direction: column; gap: 22px; outline: none; }
.rail[data-shell-layout='wide'] { grid-row: 1; grid-column: 1; padding: 22px 14px; position: sticky; top: 0; align-self: start; height: calc(100dvh - var(--astra-banner-h, 0px)); overflow-y: auto; }
.body { background: linear-gradient(to right, var(--astra-rail) var(--astra-rail-w), transparent var(--astra-rail-w)); }
.body::before { content: ''; grid-row: 1; grid-column: 1; justify-self: end; width: 1px; background: var(--astra-line); }
.content { grid-row: 1; padding: 26px 32px 56px; min-width: 0; width: 100%; max-width: 1520px; margin-inline: auto; }
.bar { display: none; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 14px; background: var(--astra-rail); border-bottom: 1px solid var(--astra-line); }
.name { display: inline-flex; align-items: center; gap: 8px; font-family: var(--astra-display); font-weight: 500; font-size: 14px; color: var(--astra-text); text-decoration: none; letter-spacing: 0.22em; }
.spin { color: var(--astra-accent); }
.ghost-navigation-shell-overlay { position: fixed; inset: 0; z-index: 50; background: color-mix(in srgb, var(--astra-ground) 70%, transparent); }
.ghost-navigation-shell-drawer { position: fixed; inset-block: 0; left: 0; z-index: 51; box-sizing: border-box; width: min(300px, calc(100vw - 48px)); padding: 22px 14px; display: flex; flex-direction: column; gap: 22px; overflow-y: auto; background: var(--astra-panel-solid); border-right: 1px solid var(--astra-line); }
.ghost-navigation-shell-drawer .rail { flex: 1; }
/* The close button is drawn by GhostVue, so it takes the look of .btn from here. */
.ghost-navigation-shell-close { align-self: flex-end; height: var(--astra-control-h); padding: 0 15px; border: 1px solid var(--astra-line-strong); border-radius: var(--astra-radius-pill); background: transparent; color: var(--astra-text); font: inherit; font-weight: 500; cursor: pointer; }
.ghost-navigation-shell-close:hover { background: var(--astra-hover); }

@media (max-width: 899px) {
  .body { grid-template-columns: minmax(0, 1fr); }
  .rail[data-shell-layout='wide'], .body::before { display: none; }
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

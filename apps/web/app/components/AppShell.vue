<script setup lang="ts">
import type { Marking } from '@astra/core'

export interface NavItem { to: string; label: string; count?: number; exact?: boolean }
defineProps<{ marking: Marking; nav: NavItem[]; footNav?: NavItem[] }>()
</script>

<template>
  <div class="shell">
    <MarkingBanner :marking="marking" place="top" />
    <div class="body">
      <aside class="rail" aria-label="Main">
        <div class="brand">
          <NuxtLink to="/" class="name">ASTRA</NuxtLink>
          <slot name="context" />
        </div>
        <nav>
          <NuxtLink v-for="n in nav" :key="n.to" :to="n.to" class="nav-link" :class="{ exact: n.exact }">
            <span>{{ n.label }}</span><span v-if="n.count !== undefined" class="count">{{ n.count }}</span>
          </NuxtLink>
        </nav>
        <div class="rail-foot">
          <slot name="rail" />
          <nav v-if="footNav?.length" aria-label="Administration">
            <NuxtLink v-for="n in footNav" :key="n.to" :to="n.to" class="nav-link">{{ n.label }}</NuxtLink>
          </nav>
          <div class="theme">
            <span class="muted" aria-hidden="true">Theme</span>
            <ThemeToggle />
          </div>
        </div>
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
.brand { padding: 0 10px; display: grid; gap: 2px; }
.name { font-weight: 700; font-size: 16px; color: var(--astra-text); text-decoration: none; letter-spacing: 0.02em; }
nav { display: grid; gap: 2px; }
.nav-link { display: flex; justify-content: space-between; align-items: center; min-height: 36px; padding: 0 10px; border-radius: var(--astra-radius-panel); color: var(--astra-text); text-decoration: none; }
.nav-link:hover, .nav-link.router-link-active:not(.exact), .nav-link.router-link-exact-active { background: var(--astra-hover); }
.nav-link.router-link-active:not(.exact), .nav-link.router-link-exact-active { font-weight: 600; }
.count { color: var(--astra-muted); font-variant-numeric: tabular-nums; }
.rail-foot { margin-top: auto; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; border-top: 1px solid var(--astra-line); padding-top: 14px; }
.theme { display: grid; gap: 6px; padding: 0 10px; }
.content { padding: 24px 28px 48px; min-width: 0; }
/* On a narrow screen the rail stacks above the content. */
@media (max-width: 800px) {
  .body { grid-template-columns: minmax(0, 1fr); }
  .rail { border-right: 0; border-bottom: 1px solid var(--astra-line); padding: 12px; gap: 10px; }
  nav { display: flex; flex-wrap: wrap; gap: 4px; }
  .nav-link { gap: 8px; }
  .rail-foot { margin-top: 0; }
  .content { padding: 16px 14px 40px; }
}
</style>

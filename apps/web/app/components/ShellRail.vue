<script setup lang="ts">
import type { NavItem } from './AppShell.vue'

/** What the navigation holds. GhostNavigationShell shows it in the side rail or, on a narrow screen, in the menu drawer. */
defineProps<{ nav: NavItem[]; footNav?: NavItem[] }>()
</script>

<template>
  <div class="brand">
    <NuxtLink to="/" class="name"><AstraMark :size="24" />ASTRA</NuxtLink>
    <slot name="context" />
  </div>
  <div class="links">
    <NuxtLink v-for="n in nav" :key="n.to" :to="n.to" class="nav-link" :class="{ exact: n.exact }">
      <AppIcon v-if="n.icon" :name="n.icon" />
      <span class="label">{{ n.label }}</span><span v-if="n.running" class="busy" :title="`${n.running} running`"><GhostSpinner class="spin" label="Running:" />{{ n.running }}</span><span v-if="n.count !== undefined" class="count">{{ n.count }}</span>
    </NuxtLink>
  </div>
  <div class="rail-foot">
    <div v-if="footNav?.length" class="links" role="group" aria-label="Administration">
      <NuxtLink v-for="n in footNav" :key="n.to" :to="n.to" class="nav-link">
        <AppIcon v-if="n.icon" :name="n.icon" />
        <span class="label">{{ n.label }}</span>
      </NuxtLink>
    </div>
    <slot name="rail" />
    <ThemeToggle class="theme" />
  </div>
</template>

<style scoped>
.brand { padding: 0 8px; display: grid; gap: 14px; }
.name { display: inline-flex; align-items: center; gap: 10px; font-family: var(--astra-display); font-weight: 500; font-size: 15px; color: var(--astra-text); text-decoration: none; letter-spacing: 0.22em; }
.links { display: grid; gap: 4px; }
.nav-link { display: flex; align-items: center; gap: 10px; min-height: var(--astra-input-h); padding: 0 10px; border: 1px solid transparent; border-radius: var(--astra-radius-control); color: var(--astra-muted); font-weight: 500; text-decoration: none; }
.nav-link .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nav-link:hover { color: var(--astra-text); background: var(--astra-hover); }
.nav-link.router-link-active:not(.exact), .nav-link.router-link-exact-active { color: var(--astra-text); background: var(--astra-panel); border-color: var(--astra-line); }
.nav-link.router-link-active:not(.exact) .app-icon, .nav-link.router-link-exact-active .app-icon { color: var(--astra-accent); }
.count { color: var(--astra-muted); font-variant-numeric: tabular-nums; }
.busy { display: inline-flex; align-items: center; gap: 6px; color: var(--astra-text); font-size: 12.5px; font-variant-numeric: tabular-nums; }
.busy .spin { width: 12px; height: 12px; color: var(--astra-accent); }
.rail-foot { margin-top: auto; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.theme { justify-self: start; margin-left: 8px; }
@media (pointer: coarse) { .nav-link { min-height: 44px; } }
</style>

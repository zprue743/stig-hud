<script setup lang="ts">
import type { NavItem } from './AppShell.vue'

/** What the navigation holds: the same content sits in the side rail and, on a narrow screen, in the menu drawer. */
defineProps<{ nav: NavItem[]; footNav?: NavItem[] }>()
</script>

<template>
  <div class="brand">
    <NuxtLink to="/" class="name">ASTRA</NuxtLink>
    <slot name="context" />
  </div>
  <nav aria-label="Main">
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
</template>

<style scoped>
.brand { padding: 0 10px; display: grid; gap: 2px; }
.name { font-weight: 700; font-size: 16px; color: var(--astra-text); text-decoration: none; letter-spacing: 0.02em; }
nav { display: grid; gap: 2px; }
.nav-link { display: flex; justify-content: space-between; align-items: center; min-height: var(--astra-input-h); padding: 0 10px; border-radius: var(--astra-radius-panel); color: var(--astra-text); text-decoration: none; }
.nav-link:hover, .nav-link.router-link-active:not(.exact), .nav-link.router-link-exact-active { background: var(--astra-hover); }
.nav-link.router-link-active:not(.exact), .nav-link.router-link-exact-active { font-weight: 600; }
.count { color: var(--astra-muted); font-variant-numeric: tabular-nums; }
.rail-foot { margin-top: auto; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; border-top: 1px solid var(--astra-line); padding-top: 14px; }
.theme { display: grid; gap: 6px; padding: 0 10px; }
</style>

<script setup lang="ts">
/**
 * The small line icons used in the navigation and on icon buttons. GhostVue has no icon component
 * (see ghostvue_feedback.md), so the handful this app needs are drawn here. Always decorative:
 * the control that holds one carries the name.
 */
const PATHS = {
  repositories: 'M4 6.5 12 3l8 3.5-8 3.5zM4 12l8 3.5 8-3.5M4 17.5 12 21l8-3.5',
  overview: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
  checklist: 'M4 6h16M4 12h16M4 18h10',
  scans: 'M3 12h4l3-8 4 16 3-8h4',
  fixes: 'M14 6l4 4-9 9H5v-4z',
  reporting: 'M5 20V10M12 20V4M19 20v-7',
  library: 'M5 4h4v16H5zM11 4h4v16h-4zM17 6l3 14',
  team: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c.6-4 11.4-4 12 0M16 5.2a3 3 0 0 1 0 5.6M18 15.5c1.7.500 2.8 1.9 3 4.5',
  tokens: 'M15 9a4 4 0 1 0-3.9 4L4 20v-3h3v-3h2.5',
  admin: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-5 15-5 16 0',
  light: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19',
  dark: 'M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z',
  system: 'M3 5h18v12H3zM9 21h6',
  signout: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9',
  menu: 'M4 7h16M4 12h16M4 17h16',
  star: 'M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z',
} as const
export type IconName = keyof typeof PATHS
defineProps<{ name: IconName; size?: number }>()
</script>

<template>
  <svg class="app-icon" :width="size ?? 18" :height="size ?? 18" viewBox="0 0 24 24" aria-hidden="true" focusable="false" :data-solid="name === 'star' || undefined">
    <path :d="PATHS[name]" />
  </svg>
</template>

<style scoped>
.app-icon { flex: none; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.app-icon[data-solid] { fill: currentColor; stroke: none; }
</style>

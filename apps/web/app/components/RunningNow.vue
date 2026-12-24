<script setup lang="ts">
/**
 * What ASTRA is working on in a repository, each linked to where it can be followed. Shows nothing when nothing runs.
 * With a rule, only the scans that cover it: the rule's page shows its fixes, running ones too, in RelatedFixes.
 */
const props = defineProps<{ repoId: string; groupId?: string }>()
const { running } = useRunning()
const shown = computed(() => running.value.filter((w) => w.repositoryId === props.repoId && (!props.groupId || (w.kind === 'scan' && (!w.groupIds || w.groupIds.includes(props.groupId))))))
</script>

<template>
  <section v-if="shown.length" class="panel running" aria-labelledby="running-h">
    <h2 id="running-h">Running now</h2>
    <ul>
      <li v-for="w in shown" :key="w.key">
        <NuxtLink :to="w.href">{{ w.title }}</NuxtLink>
        <LiveProgress :live="w" />
      </li>
    </ul>
  </section>
</template>

<style scoped>
.running { margin-bottom: 20px; border-color: color-mix(in srgb, var(--astra-accent) 45%, transparent); }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 14px; }
li { display: grid; grid-template-columns: minmax(160px, 1fr) minmax(0, 2fr); gap: 6px 20px; align-items: center; overflow-wrap: anywhere; }
@media (max-width: 760px) { li { grid-template-columns: minmax(0, 1fr); } }
</style>

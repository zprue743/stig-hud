<script setup lang="ts">
import type { StackPoint } from './StackedColumns.vue'

/** The figures behind the charts, with the exact STIG terms a reviewer or assessor would use. */
defineProps<{ points: (StackPoint & { seriousOpen: number })[]; upcoming: { label: string; due: number }[] }>()
</script>

<template>
  <div class="stack">
    <div class="table-scroll">
      <table class="plain">
        <caption>Progress through the period</caption>
        <thead>
          <tr>
            <th scope="col">Period</th>
            <th scope="col" class="right">Settled<small>Not a finding or Not applicable</small></th>
            <th scope="col" class="right">Needs work<small>Open</small></th>
            <th scope="col" class="right">Not yet assessed<small>Not reviewed</small></th>
            <th scope="col" class="right">Most serious, open<small>CAT I, Open</small></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in points" :key="p.key">
            <th scope="row">{{ p.full }}</th>
            <td class="right">{{ p.settled }}</td><td class="right">{{ p.needsWork }}</td><td class="right">{{ p.notAssessed }}</td><td class="right">{{ p.seriousOpen }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="table-scroll">
      <table class="plain">
        <caption>Answers due for re-check</caption>
        <thead><tr><th scope="col">When</th><th scope="col" class="right">Answers<small>Not a finding, entered by hand</small></th></tr></thead>
        <tbody><tr v-for="u in upcoming" :key="u.label"><th scope="row">{{ u.label }}</th><td class="right">{{ u.due }}</td></tr></tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
caption { text-align: left; font-weight: 600; padding-bottom: 6px; }
th small { display: block; font-weight: 400; color: var(--astra-muted); }
tbody th { font-weight: 400; text-align: left; white-space: nowrap; }
</style>

<script setup lang="ts">
import { longDay, type ReportResponse } from '~/utils/reports'

/** A frozen copy of a report, opened from a share link (spec 8B). */
const route = useRoute()
const { data, error } = await useFetch<ReportResponse & { scope: string; createdAt: string; createdByName: string | null }>(() => `/api/reports/shared/${String(route.params.token)}`)
useHead({ title: 'Shared report' })
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>Shared report</h1>
        <p v-if="data" class="lede">{{ data.scope }}</p>
      </div>
    </div>
    <p v-if="error || !data" class="panel" role="alert">
      This link does not open a report for you. It may be mistyped, more than a year old, or for a team you cannot see. <NuxtLink to="/reporting">Open the current report</NuxtLink>
    </p>
    <template v-else>
      <p class="panel frozen-note">
        This is a copy made on {{ longDay(data.createdAt.slice(0, 10)) }}{{ data.createdByName ? ` by ${data.createdByName}` : '' }}. It does not change. <NuxtLink to="/reporting">Open the current report</NuxtLink>
      </p>
      <ReportView :frozen="{ report: data.report, headline: data.headline }" />
    </template>
  </div>
</template>

<style scoped>
.frozen-note { margin-bottom: 14px; max-width: 80ch; }
@media print { .frozen-note a { display: none; } }
</style>

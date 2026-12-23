<script setup lang="ts">
useHead({ title: 'Reporting' })
const { data: repos } = await useFetch('/api/repositories', { key: 'repositories', default: () => [] })
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>Reporting</h1>
        <p class="lede">Where each application stands against its security requirements.</p>
      </div>
    </div>
    <section class="panel">
      <p v-if="repos.length === 0" class="muted">There is nothing to report on yet.</p>
      <ul v-else class="simple">
        <li v-for="r in repos" :key="r.id"><NuxtLink :to="`/repos/${r.id}/reporting`">{{ r.fullPath }}</NuxtLink> <span class="muted">{{ r.teamName }}</span></li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.simple { margin: 0; padding-left: 18px; display: grid; gap: 6px; }
</style>

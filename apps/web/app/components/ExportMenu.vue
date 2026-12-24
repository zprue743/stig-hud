<script setup lang="ts">
defineProps<{ checklistId: string }>()
const { busy, error, download } = useDownload()
const formats = [
  { format: 'cklb', label: 'CKLB', hint: 'STIG Viewer 3' },
  { format: 'ckl', label: 'CKL', hint: 'STIG Viewer 2' },
  { format: 'csv', label: 'CSV', hint: 'Spreadsheet' },
]
</script>

<template>
  <div class="export" role="group" aria-label="Export checklist">
    <span class="muted">Export</span>
    <a v-for="f in formats" :key="f.format" class="btn" data-size="sm" :href="`/api/checklists/${checklistId}/export?format=${f.format}`" :title="f.hint" download>{{ f.label }}</a>
    <GhostButton class="btn" data-size="sm" title="Plan of Action and Milestones: one row per Open item" :loading="busy !== ''" @click="download(`/api/checklists/${checklistId}/poam`)">POA&amp;M</GhostButton>
    <span v-if="error" class="error-text" role="alert">{{ error }}</span>
  </div>
</template>

<style scoped>
.export { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
</style>

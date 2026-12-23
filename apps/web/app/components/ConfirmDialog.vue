<script setup lang="ts">
import { GhostDialog, GhostDialogClose, GhostDialogContent, GhostDialogDescription, GhostDialogOverlay, GhostDialogTitle } from '@ghostvue/themes/components'

defineProps<{ title: string; confirmLabel: string; busy?: boolean; danger?: boolean }>()
const open = defineModel<boolean>('open', { default: false })
defineEmits<{ confirm: [] }>()
</script>

<template>
  <GhostDialog v-model:open="open">
    <GhostDialogOverlay />
    <GhostDialogContent class="dialog">
      <GhostDialogTitle>{{ title }}</GhostDialogTitle>
      <GhostDialogDescription as="div" class="dialog-body"><slot /></GhostDialogDescription>
      <div class="actions dialog-actions">
        <GhostDialogClose class="btn">Cancel</GhostDialogClose>
        <GhostButton class="btn" data-variant="primary" :loading="busy" @click="$emit('confirm')">{{ confirmLabel }}</GhostButton>
      </div>
    </GhostDialogContent>
  </GhostDialog>
</template>

<style scoped>
.dialog-body { margin-top: 8px; }
.dialog-actions { justify-content: flex-end; margin-top: 18px; }
</style>

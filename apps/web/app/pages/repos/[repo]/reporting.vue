<script setup lang="ts">
const { repo, repoId, base, canRead, canDecide, active } = await useRepoChecklist()
useHead({ title: () => `${repo.value.fullPath} reporting` })
</script>

<template>
  <div>
    <div class="page-head">
      <div>
        <h1>Reporting</h1>
        <p class="lede">{{ repo.fullPath }}{{ active ? ` against ASD STIG V${active.version}R${active.release}` : '' }}.</p>
      </div>
    </div>
    <ReportView :repository-id="repoId" :checklist-id="active?.id" :checklist-base="canRead ? base : undefined" :can-decide="canDecide" />
  </div>
</template>

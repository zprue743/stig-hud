<script setup lang="ts">
import { STATUS_LABEL } from '~/utils/labels'
import { codeCannotTell, type FixVerifyDetail } from '~/utils/fixes'

/** Why the re-check answered as it did for one rule, with the code it pointed at. */
defineProps<{ groupId: string; detail?: FixVerifyDetail }>()
const label = (s: string) => (s === 'undetermined' ? 'Undecided' : STATUS_LABEL[s as keyof typeof STATUS_LABEL] ?? s)
</script>

<template>
  <details v-if="detail" class="reason">
    <summary><span class="mono">{{ groupId }}</span>: {{ label(detail.status) }}, was {{ label(detail.was) }}</summary>
    <p>{{ detail.rationale }}</p>
    <p v-if="detail.findingDetails && detail.findingDetails !== detail.rationale"><strong v-if="codeCannotTell(detail)">What a reviewer still needs: </strong>{{ detail.findingDetails }}</p>
    <ul v-if="detail.citations.length" class="cites">
      <li v-for="(c, i) in detail.citations" :key="i" class="mono">{{ c.path }}, {{ c.startLine === c.endLine ? `line ${c.startLine}` : `lines ${c.startLine} to ${c.endLine}` }}</li>
    </ul>
    <p v-else class="muted">No code was cited.</p>
  </details>
  <p v-else class="muted reason">{{ groupId }}: the reason was not kept for this check. Run the re-check again to see it.</p>
</template>

<style scoped>
.reason { margin-top: 6px; }
summary { cursor: pointer; }
.reason p { margin: 6px 0 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.cites { margin: 6px 0 0; padding-left: 18px; font-size: 13px; overflow-wrap: anywhere; }
</style>

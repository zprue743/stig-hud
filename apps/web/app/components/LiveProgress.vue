<script setup lang="ts">
import { GhostProgress } from '@ghostvue/themes/components'
import { GhostSpinner } from '@ghostvue/vue'
import { computed } from 'vue'
import { useNow } from '../composables/useNow'
import { elapsed, livePercent, type Live } from '../utils/running'

/** The one look of running work, wherever it shows: a turning ring, what is happening, how far it is, a moving bar and a running clock. */
const props = defineProps<{ live: Live; size?: 'row' | 'panel' }>()
const now = useNow()
const percent = computed(() => livePercent(props.live))
</script>

<template>
  <div class="live" :data-size="size ?? 'row'">
    <div class="line">
      <GhostSpinner class="spin" label="In progress" />
      <span class="label">{{ live.label }}</span>
      <span v-if="live.total" class="count">{{ live.done }} of {{ live.total }} {{ live.total === 1 ? 'rule' : 'rules' }}</span>
      <span class="time">{{ now ? elapsed(live.startedAt, now) : '' }}</span>
    </div>
    <GhostProgress class="live-bar" :label="live.label" :value="percent" :max="100" active />
    <span v-if="live.doing" class="doing" :title="live.doing">{{ live.doing }}</span>
  </div>
</template>

<style scoped>
.live { display: grid; gap: 5px; min-width: min(280px, 100%); }
.line { display: flex; flex-wrap: wrap; gap: 0 8px; align-items: center; }
.spin { flex: none; width: 13px; height: 13px; color: var(--astra-accent); }
.label { font-weight: 600; }
.count, .time, .doing { color: var(--astra-muted); font-variant-numeric: tabular-nums; }
.time { margin-left: auto; min-width: 4ch; text-align: right; }
.doing { font-family: var(--astra-mono); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.live-bar { height: 4px; }
.live[data-size='row'] .count, .live[data-size='row'] .time { font-size: 12.5px; }
td > .live { min-width: 280px; }
.live[data-size='row'] .doing { max-width: 320px; }
.live[data-size='panel'] { gap: 10px; }
.live[data-size='panel'] .spin { width: 20px; height: 20px; }
.live[data-size='panel'] .label { font-size: 16px; }
.live[data-size='panel'] .live-bar { height: 6px; }
</style>

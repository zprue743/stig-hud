<script setup lang="ts">
import { computed, ref } from 'vue'

/** One measure over the period as a line, with the first, highest and latest values labelled and the rest on hover. */
export interface TrendPoint { key: string; label: string; full: string; value: number }
const props = defineProps<{ points: TrendPoint[]; label: string; unit: string }>()

const W = 300, H = 64, PAD = 6
const top = computed(() => Math.max(1, ...props.points.map((p) => p.value)))
const xy = computed(() => props.points.map((p, i) => ({
  ...p,
  x: props.points.length === 1 ? W / 2 : (i / (props.points.length - 1)) * W,
  y: PAD + (1 - p.value / top.value) * (H - 2 * PAD),
})))
const path = computed(() => xy.value.map((p) => `${p.x},${p.y}`).join(' '))
const peak = computed(() => xy.value.reduce((b, p) => (p.value > b.value ? p : b), xy.value[0]!))
const active = ref<number | null>(null)
const shown = computed(() => xy.value[active.value ?? xy.value.length - 1])
const pos = (p: { x: number; y: number }) => ({ left: `${(p.x / W) * 100}%`, top: `${(p.y / H) * 100}%` })
</script>

<template>
  <div v-if="points.length" class="trend">
    <div class="plot" @mouseleave="active = null">
      <svg :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" role="img" :aria-label="`${label}. ${points.map((p) => `${p.full}: ${p.value}`).join('. ')}.`">
        <line class="base" x1="0" :x2="W" :y1="H - PAD" :y2="H - PAD" />
        <line v-if="active !== null" class="cross" :x1="xy[active]!.x" :x2="xy[active]!.x" y1="0" :y2="H" />
        <polyline class="line" :points="path" />
      </svg>
      <span v-if="shown" class="dot" :style="pos(shown)" aria-hidden="true" />
      <span v-if="peak && peak.value > xy[0]!.value && peak.value > xy.at(-1)!.value" class="val" :style="pos(peak)" aria-hidden="true">{{ peak.value }}</span>
      <span class="val first" :style="{ top: pos(xy[0]!).top }" aria-hidden="true">{{ xy[0]!.value }}</span>
      <span class="val last" :style="{ top: pos(xy.at(-1)!).top }" aria-hidden="true">{{ xy.at(-1)!.value }}</span>
      <div class="hits" aria-hidden="true">
        <span v-for="(p, i) in xy" :key="p.key" @mouseenter="active = i" />
      </div>
    </div>
    <div class="axis muted" aria-hidden="true"><span>{{ points[0]!.label }}</span><span>{{ points.at(-1)!.label }}</span></div>
    <p class="readout" aria-hidden="true"><strong>{{ shown?.value }}</strong> {{ unit }}, {{ shown?.full }}</p>
  </div>
</template>

<style scoped>
.plot { position: relative; height: 72px; margin: 14px 22px 0; }
svg { display: block; width: 100%; height: 100%; overflow: visible; }
.line { fill: none; stroke: var(--astra-text); stroke-width: 2; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
.base { stroke: var(--astra-line); stroke-width: 1; vector-effect: non-scaling-stroke; }
.cross { stroke: var(--astra-line-strong); stroke-width: 1; vector-effect: non-scaling-stroke; }
.dot { position: absolute; width: 8px; height: 8px; margin: -4px 0 0 -4px; border-radius: 50%; background: var(--astra-open); box-shadow: 0 0 0 2px var(--astra-panel-solid); pointer-events: none; }
.val { position: absolute; font-size: 12px; line-height: 1; translate: -50% -18px; pointer-events: none; }
.val.first { left: -12px; translate: -50% -50%; }
.val.last { left: calc(100% + 12px); translate: -50% -50%; }
.hits { position: absolute; inset: 0; display: flex; }
.hits span { flex: 1; }
.axis { display: flex; justify-content: space-between; font-size: 12px; margin: 4px 22px 0; }
.readout { margin-top: 6px; font-size: 13px; color: var(--astra-muted); }
.readout strong { color: var(--astra-text); }
@media print { .readout { display: none; } .dot { print-color-adjust: exact; } }
</style>

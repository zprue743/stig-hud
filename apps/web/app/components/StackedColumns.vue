<script setup lang="ts">
import { computed } from 'vue'
import { percent } from '~/utils/reports'

/** One column per period, every requirement split three ways. The stack order never changes, so position carries meaning as well as color. */
export interface StackPoint { key: string; label: string; full: string; settled: number; needsWork: number; notAssessed: number }
const props = defineProps<{ points: StackPoint[]; label: string }>()

const cols = computed(() => props.points.map((p, i) => {
  const total = p.settled + p.needsWork + p.notAssessed
  const n = props.points.length
  return {
    ...p, total, pct: percent(p.settled, total),
    // A percentage over the first, middle and last column is enough to read the pace without a number on every bar.
    marked: i === 0 || i === n - 1 || (n > 4 && i === Math.floor((n - 1) / 2)),
    side: i < n / 3 ? 'start' : i >= (2 * n) / 3 ? 'end' : 'middle',
  }
}))
</script>

<template>
  <div class="stacked">
    <ul class="legend" aria-hidden="true">
      <li><i class="sw settled" />Settled</li>
      <li><i class="sw work" />Needs work</li>
      <li><i class="sw none" />Not yet assessed</li>
    </ul>
    <ol class="cols" :aria-label="label">
      <li v-for="c in cols" :key="c.key" class="col" tabindex="0" :data-side="c.side">
        <span class="top" :class="{ quiet: !c.marked }" aria-hidden="true">{{ c.pct }}%</span>
        <span class="bar" aria-hidden="true">
          <i v-if="c.notAssessed" class="seg none" :style="{ flexGrow: c.notAssessed }" />
          <i v-if="c.needsWork" class="seg work" :style="{ flexGrow: c.needsWork }" />
          <i v-if="c.settled" class="seg settled" :style="{ flexGrow: c.settled }" />
        </span>
        <span class="x" aria-hidden="true">{{ c.label }}</span>
        <span class="tip">
          <strong>{{ c.full }}</strong>
          <span><i class="sw settled" aria-hidden="true" />{{ c.settled }} settled ({{ c.pct }}%)</span>
          <span><i class="sw work" aria-hidden="true" />{{ c.needsWork }} {{ c.needsWork === 1 ? 'needs' : 'need' }} work</span>
          <span><i class="sw none" aria-hidden="true" />{{ c.notAssessed }} not yet assessed</span>
        </span>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; list-style: none; margin: 0 0 10px; padding: 0; }
.legend li { display: inline-flex; align-items: center; gap: 6px; }
.sw { display: inline-block; width: 11px; height: 11px; border-radius: 2px; flex: none; }
.settled { background: var(--astra-naf); }
/* The hatch tells needs-work from settled without relying on red against green. */
.work { background: repeating-linear-gradient(135deg, var(--astra-open) 0 5px, color-mix(in srgb, var(--astra-open) 72%, var(--astra-panel-solid)) 5px 7px); }
.none { background: transparent; box-shadow: inset 0 0 0 1px var(--astra-line-strong); }

.cols { display: flex; align-items: stretch; gap: clamp(3px, 1.4vw, 18px); list-style: none; margin: 0; padding: 0; height: 250px; }
.col { position: relative; flex: 1 1 0; min-width: 0; max-width: 72px; margin-inline: auto; display: flex; flex-direction: column; align-items: stretch; gap: 4px; border-radius: 3px; outline-offset: 2px; }
.top, .x { text-align: center; font-size: 12px; line-height: 16px; white-space: nowrap; }
.top.quiet { visibility: hidden; }
.x { color: var(--astra-muted); overflow: hidden; }
.bar { flex: 1; display: flex; flex-direction: column; gap: 2px; min-height: 0; }
.seg { display: block; flex-basis: 0; min-height: 2px; }
.seg:first-child { border-radius: 3px 3px 0 0; }
.col:hover .bar, .col:focus-visible .bar { filter: brightness(1.12); }

.tip { display: none; position: absolute; bottom: calc(100% - 14px); z-index: 2; width: max-content; max-width: 230px; padding: 8px 10px; background: var(--astra-ground); color: var(--astra-text); border: 1px solid var(--astra-line-strong); border-radius: var(--astra-radius-panel); gap: 3px; pointer-events: none; }
.tip span { display: flex; align-items: center; gap: 6px; }
.col[data-side='start'] .tip { left: 0; }
.col[data-side='middle'] .tip { left: 50%; translate: -50% 0; }
.col[data-side='end'] .tip { right: 0; }
.col:hover .tip, .col:focus .tip { display: grid; }
@media (max-width: 520px) { .top.quiet, .x { font-size: 10px; } .cols { height: 200px; } }
@media print { .cols { height: 150px; } .work { print-color-adjust: exact; } .seg, .sw { print-color-adjust: exact; } }
</style>

<script setup lang="ts">
import type { Severity, Status } from '@astra/core'
import { GhostHoverCard, GhostHoverCardContent, GhostHoverCardTrigger } from '@ghostvue/vue'
import { computed, nextTick, ref } from 'vue'
import { CAT_LABEL, STATUS_LABEL } from '../utils/labels'
import CatBadge from './CatBadge.vue'
import StatusChip from './StatusChip.vue'

export interface StripItem { groupId: string; status: Status; severity: Severity; title?: string; stateLine?: string }
const props = defineProps<{ items: StripItem[]; base: string }>()
const emit = defineEmits<{ navigate: [href: string] }>()

const ORDER: Status[] = ['open', 'not_a_finding', 'not_applicable', 'not_reviewed']
const SEVERITY_ORDER: Severity[] = ['high', 'medium', 'low']

const rows = computed(() => {
  let index = 0
  return SEVERITY_ORDER.map((severity) => {
    const cells = props.items
      .filter((i) => i.severity === severity)
      .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.groupId.localeCompare(b.groupId))
      .map((item) => ({ item, index: index++, href: `${props.base}/checklist/${item.groupId}` }))
    return { severity, cells, open: cells.filter((c) => c.item.status === 'open').length }
  }).filter((r) => r.cells.length)
})
const total = computed(() => props.items.length)

// One tab stop for the whole strip; arrow keys move within it.
const active = ref(0)
const root = ref<HTMLElement>()
async function move(to: number) {
  const next = Math.min(total.value - 1, Math.max(0, to))
  active.value = next
  await nextTick()
  root.value?.querySelector<HTMLElement>(`[data-cell="${next}"]`)?.focus()
}
function onKey(e: KeyboardEvent, index: number, href: string) {
  if (e.key === 'Enter') {
    e.preventDefault()
    emit('navigate', href)
    return
  }
  const step: Record<string, number> = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: total.value - 1 }
  const to = step[e.key]
  if (to === undefined) return
  e.preventDefault()
  void move(to)
}
function onClick(e: MouseEvent, href: string) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
  e.preventDefault()
  emit('navigate', href)
}

// A finger cannot hover: a tap on a cell shows its card under the strip, and the card links to the rule.
const touched = ref(false)
const tapped = ref<{ item: StripItem; href: string } | null>(null)
function onCellClick(e: MouseEvent, cell: { item: StripItem; href: string }) {
  if (!touched.value) return onClick(e, cell.href)
  e.preventDefault()
  tapped.value = tapped.value?.item.groupId === cell.item.groupId ? null : cell
}
</script>

<template>
  <div ref="root" class="rule-strip">
    <ul class="legend" data-legend aria-label="Statuses">
      <li v-for="s in ORDER" :key="s">
        <a :href="`${base}/checklist?status=${s}`" @click="onClick($event, `${base}/checklist?status=${s}`)"><StatusChip :status="s" /></a>
      </li>
    </ul>
    <div v-for="row in rows" :key="row.severity" class="row" :data-severity-row="row.severity">
      <div class="row-head">
        <CatBadge :severity="row.severity" />
        <span class="muted">{{ row.open }} open of {{ row.cells.length }}</span>
      </div>
      <div class="cells" role="group" :aria-label="`${CAT_LABEL[row.severity]} rules`">
        <GhostHoverCard v-for="c in row.cells" :key="c.item.groupId" :open-delay="250" :close-delay="120">
          <GhostHoverCardTrigger
            as="a"
            role="link"
            class="cell"
            :href="c.href"
            :data-cell="c.index"
            :data-status="c.item.status"
            :aria-label="`${c.item.groupId}, ${STATUS_LABEL[c.item.status]}`"
            :tabindex="c.index === active ? 0 : -1"
            :aria-expanded="tapped ? tapped.item.groupId === c.item.groupId : undefined"
            @focus="active = c.index"
            @keydown="onKey($event, c.index, c.href)"
            @pointerdown="touched = $event.pointerType === 'touch'"
            @click="onCellClick($event, c)"
          />
          <GhostHoverCardContent class="rule-card" data-rule-card placement="bottom-start" :offset="8" :shift="{ padding: 12 }">
            <p class="card-head">
              <span class="mono">{{ c.item.groupId }}</span>
              <CatBadge :severity="c.item.severity" />
              <StatusChip :status="c.item.status" />
            </p>
            <p v-if="c.item.title" class="card-title">{{ c.item.title }}</p>
            <p v-if="c.item.stateLine" class="muted">{{ c.item.stateLine }}</p>
            <a :href="c.href" @click="onClick($event, c.href)">Open this rule</a>
          </GhostHoverCardContent>
        </GhostHoverCard>
      </div>
    </div>
    <div v-if="tapped" class="rule-card tapped" data-rule-card role="status">
      <p class="card-head">
        <span class="mono">{{ tapped.item.groupId }}</span>
        <CatBadge :severity="tapped.item.severity" />
        <StatusChip :status="tapped.item.status" />
      </p>
      <p v-if="tapped.item.title" class="card-title">{{ tapped.item.title }}</p>
      <p v-if="tapped.item.stateLine" class="muted">{{ tapped.item.stateLine }}</p>
      <p class="card-actions">
        <a class="btn" data-variant="primary" :href="tapped.href" @click="onClick($event, tapped.href)">Open this rule</a>
        <button type="button" class="btn" @click="tapped = null">Close</button>
      </p>
    </div>
  </div>
</template>

<style scoped>
.rule-strip { display: grid; gap: 14px; }
.legend { display: flex; flex-wrap: wrap; gap: 6px 18px; list-style: none; margin: 0; padding: 0; justify-content: flex-end; align-items: center; font-size: 13px; }
.legend li { display: flex; }
.legend a { display: inline-flex; text-decoration: none; border-radius: var(--astra-radius-control); }
.legend a:hover { text-decoration: underline; text-decoration-color: var(--astra-muted); }
.row { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 8px 16px; align-items: start; }
.row-head { display: grid; gap: 6px; justify-items: start; font-size: 13px; }
.cells { display: flex; flex-wrap: wrap; gap: 5px; padding-top: 4px; align-items: center; }
/*
 * Each rule is a star. Status is carried by size and form as well as color: an open rule is the
 * largest and has a halo, a settled one is a plain disc, not applicable is a short dash, and a
 * rule nobody has reviewed is a small ring. The padding ring gives each a larger area to hit.
 */
.cell { box-sizing: border-box; width: 11px; height: 11px; border-radius: 50%; border: 1.5px solid var(--astra-nr); background: transparent; outline-offset: 2px; position: relative; }
.cell::after { content: ''; position: absolute; inset: -4px; }
.cell[data-status='not_reviewed'] { width: 7px; height: 7px; margin: 2px; }
.cell[data-status='open'] { background: var(--astra-open); border-color: var(--astra-open); box-shadow: 0 0 0 3px color-mix(in srgb, var(--astra-open) 22%, transparent), 0 0 12px var(--astra-glow-open); }
.cell[data-status='not_a_finding'] { background: var(--astra-naf); border-color: var(--astra-naf); box-shadow: 0 0 8px var(--astra-glow-naf); }
.cell[data-status='not_applicable'] { background: var(--astra-na); border-color: var(--astra-na); border-radius: 2px; height: 4px; margin-block: 3.5px; }
.cell:hover, .cell:focus-visible { outline: 2px solid var(--astra-text); }
@media (max-width: 640px) { .row { grid-template-columns: minmax(0, 1fr); } .legend { justify-content: flex-start; } }
/* On a touch screen the cells grow so that each has a 24 pixel area to tap. */
@media (pointer: coarse) {
  .cells { gap: 8px; }
  .cell, .cell[data-status='not_reviewed'] { width: 16px; height: 16px; margin: 0; }
  .cell[data-status='not_applicable'] { height: 8px; margin-block: 4px; }
  .legend a { min-height: 44px; align-items: center; }
}
.cell[aria-expanded='true'] { outline: 2px solid var(--astra-text); }
</style>

<style>
.rule-card { z-index: 40; width: min(340px, calc(100vw - 24px)); padding: 12px 14px; display: grid; gap: 8px; background: var(--astra-panel-solid); border: 1px solid var(--astra-line-strong); border-radius: var(--astra-radius-panel); box-shadow: 0 12px 40px var(--astra-shadow); font-size: 14px; }
.rule-card p { margin: 0; }
.rule-card .card-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rule-card .card-title { font-weight: 550; }
.rule-card.tapped { width: auto; box-shadow: none; }
.rule-card .card-actions { display: flex; flex-wrap: wrap; gap: 8px; }
</style>

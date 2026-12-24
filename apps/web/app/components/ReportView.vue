<script setup lang="ts">
import { monthName } from '@astra/core'
import { AGE_LABEL, CAUSE_PLAIN, TREND_WORDS, isWeekly, longDay, longMonth, percent, periodStart, pointLabels, type PeriodChoice, type ReportResponse } from '~/utils/reports'

/**
 * The leadership report (spec 8B). With a repository it reports on that one; without, the reader
 * picks a team, a repository or everything they can see. Given `frozen`, it shows that copy as it
 * was and offers nothing that reads or changes live data.
 */
const props = defineProps<{ repositoryId?: string; checklistId?: string; checklistBase?: string; canDecide?: boolean; frozen?: ReportResponse }>()
const route = useRoute()
const router = useRouter()
const api = useApi()
const one = (v: unknown) => (typeof v === 'string' ? v : '')

const today = useState('report-today', () => new Date().toISOString().slice(0, 10))
const period = ref<PeriodChoice>((['quarter', 'year', 'custom'] as const).find((p) => p === one(route.query.period)) ?? 'year')
const customFrom = ref(one(route.query.from) || `${today.value.slice(0, 4)}-01-01`)
const customTo = ref(one(route.query.to) || today.value)
const scope = ref(one(route.query.scope) || 'all')
const asTable = ref(false)

const { data: repos } = useNuxtData<{ id: string; fullPath: string; teamId: string; teamName: string }[]>('repositories')
const scopeOptions = computed(() => {
  const list = repos.value ?? []
  const teams = new Map(list.map((r) => [r.teamId, r.teamName]))
  return [
    { value: 'all', label: teams.size > 1 ? 'Everything I can see' : 'All repositories' },
    ...(teams.size > 1 ? [...teams].map(([id, name]) => ({ value: `team:${id}`, label: name, group: 'Teams' })) : []),
    ...list.map((r) => ({ value: `repo:${r.id}`, label: r.fullPath, group: 'Repositories' })),
  ]
})
const query = computed(() => {
  const from = periodStart(period.value, today.value, customFrom.value)
  const to = period.value === 'custom' && customTo.value >= from ? customTo.value : undefined
  const [kind, id] = scope.value.split(':')
  return {
    from, to,
    repositoryId: props.repositoryId ?? (kind === 'repo' ? id : undefined),
    teamId: !props.repositoryId && kind === 'team' ? id : undefined,
  }
})
const live = props.frozen ? null : await useFetch<ReportResponse>('/api/reports', { query, key: `report-${props.repositoryId ?? 'any'}` })
const data = computed(() => props.frozen ?? live?.data.value)
const error = computed(() => live?.error.value)
const refresh = () => live?.refresh()
watch([period, customFrom, customTo, scope], () => {
  void router.replace({ query: {
    ...(period.value !== 'year' ? { period: period.value } : {}),
    ...(period.value === 'custom' ? { from: customFrom.value, to: customTo.value } : {}),
    ...(!props.repositoryId && scope.value !== 'all' ? { scope: scope.value } : {}),
  } })
})
if (!props.frozen) useLive(['item.changed', 'checklist.changed'], useBatched(() => refresh(), 800))

const r = computed(() => data.value?.report)
const weekly = computed(() => (r.value ? isWeekly(r.value.period) : false))
// Points from before the first checklist existed have nothing in them and are left out.
const points = computed(() => (r.value?.series ?? []).filter((d) => d.settled + d.needsWork + d.notAssessed > 0).map((d) => ({ key: d.day, ...pointLabels(d.day, weekly.value), settled: d.settled, needsWork: d.needsWork, notAssessed: d.notAssessed, seriousOpen: d.seriousOpen })))
const serious = computed(() => points.value.map((p) => ({ key: p.key, label: p.label, full: p.full, value: p.seriousOpen })))
const several = computed(() => (r.value?.repositories.length ?? 0) > 1)
const teamsShown = computed(() => new Set(r.value?.repositories.map((x) => x.teamName)).size)
const oneRepo = computed(() => props.repositoryId ?? (r.value?.repositories.length === 1 ? r.value.repositories[0]!.repositoryId : undefined))
const listBase = computed(() => props.checklistBase ?? '')

const upcoming = computed(() => {
  const u = r.value?.upcoming
  if (!u) return []
  return [
    { key: 'overdue', label: 'Overdue now', full: 'Overdue now', due: u.overdue, overdue: true, month: '' },
    ...u.months.map((m, i) => ({ key: m.month, label: i === 0 || m.month.endsWith('-01') ? `${longMonth(m.month).slice(0, 3)} ${m.month.slice(0, 4)}` : longMonth(m.month).slice(0, 3), full: monthName(m.month), due: m.due, overdue: false, month: m.month })),
  ]
})
const upcomingTop = computed(() => Math.max(1, ...upcoming.value.map((u) => u.due)))
const dueTotal = computed(() => r.value?.upcoming.months.reduce((n, m) => n + m.due, 0) ?? 0)
const heavy = computed(() => {
  const u = r.value?.upcoming
  const m = u?.months.find((x) => x.month === u.heaviest)
  // A month is only worth calling out when it stands well above an even spread.
  if (!m || m.due < 5 || m.due * u!.months.length < dueTotal.value * 2) return null
  return m
})
const causes = computed(() => Object.entries(r.value?.moved.regressedBy ?? {}).map(([k, n]) => ({ label: CAUSE_PLAIN[k as keyof typeof CAUSE_PLAIN], n: n ?? 0 })).sort((a, b) => b.n - a.n))
const settledNow = computed(() => r.value?.current.settled ?? 0)
const evidenceRows = computed(() => {
  const e = r.value?.evidence
  if (!e) return []
  return [
    { label: 'Backed by evidence in the code', n: e.code },
    { label: 'Backed by a document or statement', n: e.document },
    { label: 'Entered by hand, no evidence attached', n: e.none },
  ]
})
const periodWord = computed(() => (props.frozen ? 'in this period' : period.value === 'quarter' ? 'this quarter' : period.value === 'year' ? 'this year' : 'in this period'))
const ageTop = computed(() => Math.max(1, ...(r.value?.ages ?? []).map((a) => a.count)))

// Evening out a heavy month: the plan is shown first, and nothing moves until it is confirmed.
interface Plan { maxPerMonth: number; moves: { groupId: string; title: string; from: string; newDueAt: string }[] }
const plan = ref<Plan | null>(null)
const planOpen = ref(false)
const planBusy = ref(false)
const planNote = ref('')
const planError = ref('')
async function openPlan() {
  planError.value = ''
  planNote.value = ''
  try {
    plan.value = await api<Plan>(`/api/checklists/${props.checklistId}/review-dates`)
    if (plan.value.moves.length === 0) planNote.value = 'The review dates are already as even as they can be: a date can only move earlier, and the earlier months are full.'
    else planOpen.value = true
  } catch (e) { planError.value = errorText(e) }
}
async function applyPlan() {
  if (!plan.value) return
  planBusy.value = true
  try {
    const res = await api<{ moved: number }>(`/api/checklists/${props.checklistId}/review-dates`, { method: 'POST', body: { moves: plan.value.moves.map(({ groupId, newDueAt }) => ({ groupId, newDueAt })) } })
    planOpen.value = false
    planNote.value = `${res.moved} review ${res.moved === 1 ? 'date was' : 'dates were'} moved earlier.`
    await refresh()
  } catch (e) { planError.value = errorText(e); planOpen.value = false } finally { planBusy.value = false }
}
function print() { window.print() }

// A share link opens a copy of the report as it reads now, for people who can already see these teams.
const shareBusy = ref(false)
const shareLink = ref('')
const shareNote = ref('')
const shareError = ref('')
async function share() {
  shareBusy.value = true
  shareError.value = ''
  shareNote.value = ''
  try {
    const { path } = await api<{ path: string }>('/api/reports/share', { method: 'POST', body: query.value })
    shareLink.value = `${window.location.origin}${path}`
    try {
      await navigator.clipboard.writeText(shareLink.value)
      shareNote.value = 'Link copied.'
    } catch { shareNote.value = 'Copy this link:' }
  } catch (e) { shareError.value = errorText(e) } finally { shareBusy.value = false }
}

// The POA&M covers one repository, or a whole team in one workbook.
const { busy: poamBusy, error: poamError, download } = useDownload()
const poamUrl = computed(() => {
  const rows = r.value?.repositories ?? []
  if (props.frozen) return ''
  if (rows.length === 1) return rows[0]!.checklistId ? `/api/checklists/${rows[0]!.checklistId}/poam` : ''
  const teams = new Set(rows.map((x) => x.teamId))
  return teams.size === 1 ? `/api/teams/${[...teams][0]}/poam` : ''
})
const plannedTotal = computed(() => Object.values(r.value?.plansDue ?? {}).reduce((a, b) => a + b, 0))
</script>

<template>
  <div class="report">
    <div class="controls row">
      <template v-if="!frozen">
        <AppSelect v-if="!repositoryId && scopeOptions.length > 2" v-model="scope" :options="scopeOptions" label="What to report on" />
        <div class="row tight" role="group" aria-label="Period">
          <GhostButton class="btn" :aria-pressed="period === 'quarter'" @click="period = 'quarter'">This quarter</GhostButton>
          <GhostButton class="btn" :aria-pressed="period === 'year'" @click="period = 'year'">This year</GhostButton>
          <GhostButton class="btn" :aria-pressed="period === 'custom'" @click="period = 'custom'">Custom range</GhostButton>
        </div>
        <div v-if="period === 'custom'" class="row tight">
          <label class="visually-hidden" for="rep-from">From</label><input id="rep-from" v-model="customFrom" type="date" class="input" :max="customTo">
          <span class="muted">to</span>
          <label class="visually-hidden" for="rep-to">To</label><input id="rep-to" v-model="customTo" type="date" class="input" :min="customFrom" :max="today">
        </div>
      </template>
      <div class="row tight push">
        <GhostButton class="btn" :aria-pressed="asTable" @click="asTable = !asTable">Show as table</GhostButton>
        <GhostButton v-if="poamUrl && r?.current.needsWork" class="btn" title="Plan of Action and Milestones: one row per Open item" :loading="poamBusy !== ''" @click="download(poamUrl)">Download POA&amp;M</GhostButton>
        <GhostButton v-if="!frozen && r?.total" class="btn" :loading="shareBusy" @click="share">Copy share link</GhostButton>
        <GhostButton class="btn" data-variant="primary" @click="print">Print or save as PDF</GhostButton>
      </div>
    </div>
    <p v-if="shareError" class="panel error-text" role="alert">The link could not be made. {{ shareError }}</p>
    <div v-else-if="shareLink" class="panel share" role="status">
      <p><b>{{ shareNote }}</b> It opens a copy of this report as it reads now. The copy does not change, and it opens only for people who are signed in and can already see {{ teamsShown > 1 ? 'these teams' : 'this team' }}.</p>
      <input class="input" readonly :value="shareLink" aria-label="Share link" @focus="($event.target as HTMLInputElement).select()">
    </div>
    <p v-if="poamError" class="panel error-text" role="alert">{{ poamError }}</p>
    <p v-else-if="!frozen && !poamUrl && several && r?.current.needsWork" class="muted asof">To download a POA&amp;M, choose one team or one repository.</p>

    <p v-if="error" class="panel error-text" role="alert">The report could not be loaded. {{ errorText(error) }}</p>
    <p v-else-if="!r || r.total === 0" class="panel muted">There is nothing to report on yet. The report fills in once a repository has a checklist.</p>
    <template v-else>
      <p class="asof muted">Figures as of {{ longDay(r.asOf.slice(0, 10)) }}, for {{ longDay(r.period.from) }} to {{ longDay(r.period.to) }}.</p>
      <section class="panel stand" aria-labelledby="stand-h">
        <h2 id="stand-h" class="kicker muted">Where things stand</h2>
        <p class="standing">{{ data!.headline.standing }}</p>
        <p v-if="data!.headline.outlook" class="outlook muted">{{ data!.headline.outlook }}</p>
      </section>

      <div class="figures">
        <div class="panel figure">
          <span class="muted">Settled</span><b>{{ percent(r.current.settled, r.total) }}%</b>
          <span class="muted">{{ r.startSettled === r.current.settled ? 'The same as when the period began' : `${r.current.settled > r.startSettled ? 'Up' : 'Down'} from ${percent(r.startSettled, r.total)}% when the period began` }}</span>
        </div>
        <div class="panel figure">
          <span class="muted">Need work</span><b>{{ r.current.needsWork }}</b>
          <span class="muted">{{ r.peakNeedsWork > r.current.needsWork ? `Down from a peak of ${r.peakNeedsWork}` : r.current.needsWork ? 'The most at any point in the period' : 'Nothing is open' }}</span>
        </div>
        <div class="panel figure">
          <span class="muted">Most serious, still open</span><b>{{ r.current.seriousOpen }}</b>
          <span class="muted">{{ r.oldestSeriousOpenDays === null ? 'None of the most serious kind (CAT I) are open' : `CAT I. The oldest has been open ${r.oldestSeriousOpenDays} ${r.oldestSeriousOpenDays === 1 ? 'day' : 'days'}` }}</span>
        </div>
        <div class="panel figure">
          <span class="muted">Answers due for re-check</span><b>{{ r.overdueReviews }}</b>
          <span class="muted">Answers entered by hand that are past their review date</span>
        </div>
      </div>

      <section v-if="asTable" class="panel" aria-labelledby="table-h">
        <h2 id="table-h">The figures as a table</h2>
        <ReportTable :points="points" :upcoming="upcoming.map((u) => ({ label: u.full, due: u.due }))" />
      </section>

      <section class="panel" aria-labelledby="progress-h">
        <h2 id="progress-h">Progress: all {{ r.total }} requirements, {{ weekly ? 'week by week' : 'month by month' }}</h2>
        <StackedColumns :points="points" :label="`Requirements settled, needing work and not yet assessed, ${weekly ? 'by week' : 'by month'}`" />
        <p class="muted note">Settled means the requirement is met or does not apply to this application.</p>
        <p v-for="n in r.scopeNotes" :key="n.day + n.text" class="muted note">{{ longDay(n.day) }}: {{ n.text }}</p>
      </section>

      <section class="panel" aria-labelledby="coming-h">
        <div class="head">
          <h2 id="coming-h">Review work coming up: answers due for re-check, next 6 months</h2>
          <p class="muted">{{ dueTotal }} {{ dueTotal === 1 ? 'answer comes' : 'answers come' }} due in the next six months. {{ r.upcoming.overdue ? `${r.upcoming.overdue} ${r.upcoming.overdue === 1 ? 'is' : 'are'} already overdue.` : 'None are overdue.' }}</p>
        </div>
        <ol class="coming" aria-label="Answers due for re-check by month">
          <li v-for="u in upcoming" :key="u.key" :class="{ late: u.overdue }">
            <component :is="listBase && (u.month || u.overdue) && u.due ? resolveComponent('NuxtLink') : 'span'" class="slot" v-bind="listBase && u.due ? { to: u.overdue ? `${listBase}/checklist?review=overdue` : `${listBase}/checklist?dueMonth=${u.month}`, title: `See the ${u.due} in the checklist` } : {}">
              <span class="n">{{ u.due }}</span>
              <span class="bar" aria-hidden="true"><i :style="{ height: `${(u.due / upcomingTop) * 100}%` }" /></span>
              <span class="x muted">{{ u.label }}</span>
              <span v-if="u.month && r.plansDue[u.month]" class="x planned">{{ r.plansDue[u.month] }} {{ r.plansDue[u.month] === 1 ? 'fix' : 'fixes' }} planned</span>
              <span class="visually-hidden">: {{ u.due }} due, {{ u.full }}</span>
            </component>
          </li>
        </ol>
        <p v-if="heavy" class="muted note">
          {{ longMonth(heavy.month) }} is the heavy month: {{ heavy.due }} answers{{ heavy.sameDayCluster > 1 ? `, ${heavy.sameDayCluster} of them entered on the same day` : '' }}.
          <template v-if="canDecide && checklistId"> <GhostButton class="btn" data-size="sm" @click="openPlan">Spread these out</GhostButton></template>
        </p>
        <p v-if="plannedTotal" class="muted note">Planned fixes are the scheduled completion dates entered on open items. They are the same dates the POA&amp;M shows.</p>
        <p v-if="planNote" class="note" role="status">{{ planNote }}</p>
        <p v-if="planError" class="note error-text" role="alert">{{ planError }}</p>
        <p v-if="r.upcoming.nextRelease" class="muted note">DISA usually publishes a new release each quarter. The next is likely around {{ monthName(r.upcoming.nextRelease.around.slice(0, 7)) }}{{ r.upcoming.nextRelease.typicalChanges ? ` and typically changes about ${r.upcoming.nextRelease.typicalChanges} requirements` : '' }}.</p>
      </section>

      <div class="trio">
        <section class="panel" aria-labelledby="moved-h">
          <h2 id="moved-h">What moved {{ periodWord }}</h2>
          <div class="pair">
            <div class="big"><b>{{ r.moved.newlySettled }}</b><span class="muted">newly settled</span></div>
            <div class="big"><b>{{ r.moved.regressed }}</b><span class="muted">went from settled back to needing work</span></div>
          </div>
          <template v-if="r.moved.regressed">
            <h3>Why {{ r.moved.regressed === 1 ? 'that one' : `those ${r.moved.regressed}` }} went backwards</h3>
            <ul v-if="causes.length" class="lines">
              <li v-for="c in causes" :key="c.label"><span>{{ c.label }}</span><b>{{ c.n }}</b></li>
              <li v-if="r.moved.regressed > causes.reduce((n, c) => n + c.n, 0)"><span>Changed by a reviewer, with no scan to compare</span><b>{{ r.moved.regressed - causes.reduce((n, c) => n + c.n, 0) }}</b></li>
            </ul>
            <p v-else class="muted">A reviewer changed {{ r.moved.regressed === 1 ? 'it' : 'them' }} by hand, so there is no scan to compare against.</p>
          </template>
        </section>

        <section class="panel" aria-labelledby="serious-h">
          <h2 id="serious-h">Most serious requirements still open</h2>
          <TrendLine :points="serious" label="Most serious requirements still open over the period" unit="open" />
          <h3>How long the {{ r.current.needsWork }} open {{ r.current.needsWork === 1 ? 'item has' : 'items have' }} waited</h3>
          <ul class="lines ages">
            <li v-for="a in r.ages" :key="a.band">
              <span>{{ AGE_LABEL[a.band] }}</span>
              <span class="meter" aria-hidden="true"><i :style="{ width: `${(a.count / ageTop) * 100}%` }" /></span>
              <b>{{ a.count }}</b>
              <span class="muted cat">{{ a.count === 0 ? '' : a.serious === 0 ? 'none are CAT I' : `${a.serious} ${a.serious === 1 ? 'is' : 'are'} CAT I` }}</span>
            </li>
          </ul>
        </section>

        <section class="panel" aria-labelledby="solid-h">
          <h2 id="solid-h">How solid the answers are</h2>
          <ul class="solid">
            <li v-for="e in evidenceRows" :key="e.label">
              <span class="lab"><span>{{ e.label }}</span><b>{{ e.n }}</b></span>
              <span class="meter wide" aria-hidden="true"><i class="plain" :style="{ width: `${percent(e.n, settledNow)}%` }" /></span>
            </li>
          </ul>
          <p class="muted note">Of the {{ settledNow }} settled {{ settledNow === 1 ? 'requirement' : 'requirements' }}.</p>
          <h3>Needs a decision from leadership</h3>
          <p v-if="r.decisions.length === 0" class="muted">Nothing is waiting on a decision from outside the team.</p>
          <ul v-else class="decisions">
            <li v-for="d in r.decisions" :key="d.groupId">
              <NuxtLink v-if="listBase" :to="`${listBase}/checklist/${d.groupId}`">{{ d.title }}</NuxtLink><span v-else>{{ d.title }}</span>
              <span class="muted">{{ d.reason }}</span>
            </li>
          </ul>
        </section>
      </div>

      <section v-if="several" class="panel" aria-labelledby="repos-h">
        <h2 id="repos-h">By repository</h2>
        <div class="table-scroll">
          <table class="plain">
            <thead><tr><th scope="col">Repository</th><th v-if="teamsShown > 1" scope="col">Team</th><th scope="col" class="right">Settled</th><th scope="col" class="right">Need work</th><th scope="col" class="right">Most serious, open</th><th scope="col">Since the period began</th></tr></thead>
            <tbody>
              <tr v-for="x in r.repositories" :key="x.repositoryId">
                <th scope="row"><span v-if="frozen">{{ x.fullPath }}</span><NuxtLink v-else :to="`/repos/${x.repositoryId}/reporting`">{{ x.fullPath }}</NuxtLink></th>
                <td v-if="teamsShown > 1">{{ x.teamName }}</td>
                <td class="right">{{ x.total ? `${percent(x.settled, x.total)}%` : 'No checklist' }}</td><td class="right">{{ x.needsWork }}</td><td class="right">{{ x.seriousOpen }}</td>
                <td>{{ x.total ? TREND_WORDS[x.trend] : '' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <p v-else-if="!frozen && !repositoryId && oneRepo" class="muted note"><NuxtLink :to="`/repos/${oneRepo}/reporting`">Open this repository's own report</NuxtLink></p>
    </template>

    <ConfirmDialog v-model:open="planOpen" title="Move these review dates earlier?" confirm-label="Move the dates" :busy="planBusy" @confirm="applyPlan">
      <p>{{ plan?.moves.length }} {{ plan?.moves.length === 1 ? 'answer gets' : 'answers get' }} an earlier review date, so that no month has more than {{ plan?.maxPerMonth }}. No date moves later, and each move is recorded in the rule's history.</p>
      <ul class="moves">
        <li v-for="m in plan?.moves.slice(0, 8)" :key="m.groupId"><span>{{ m.title }}</span> <span class="muted">{{ longDay(m.from.slice(0, 10)) }} to {{ longDay(m.newDueAt.slice(0, 10)) }}</span></li>
        <li v-if="(plan?.moves.length ?? 0) > 8" class="muted">and {{ plan!.moves.length - 8 }} more</li>
      </ul>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.controls { margin-bottom: 14px; }
.tight { gap: 6px; }
.push { margin-left: auto; }
.asof { margin-bottom: 12px; }
.panel + .panel, .panel + .figures, .figures + .panel, .trio + .panel, .panel + .trio { margin-top: 20px; }
.kicker { font-size: 14px; font-weight: 400; margin-bottom: 8px; }
.standing { font-size: clamp(19px, 2.2vw, 25px); line-height: 1.3; font-weight: 600; max-width: 46ch; text-wrap: balance; }
.outlook { margin-top: 10px; max-width: 78ch; }
.figures { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 20px; }
.figures .figure { display: grid; gap: 6px; align-content: start; margin: 0; }
.figure b { font-size: 34px; line-height: 1.1; font-weight: 600; }
.head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 16px; margin-bottom: 12px; }
.head h2 { margin: 0; }
.note { margin-top: 10px; }
h3 { font-size: 15px; margin: 18px 0 8px; }

.coming { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: clamp(4px, 2vw, 28px); list-style: none; margin: 0; padding: 0; }
.slot { display: grid; grid-template-rows: auto 110px auto auto; justify-items: center; gap: 4px; color: inherit; text-decoration: none; border-radius: 3px; }
a.slot:hover .bar i { filter: brightness(1.12); }
.slot .n { font-weight: 600; }
.slot .bar { display: flex; align-items: flex-end; width: min(100%, 86px); height: 100%; border-bottom: 1px solid var(--astra-line); }
.slot .bar i { display: block; width: 100%; min-height: 1px; background: var(--astra-text); border-radius: 3px 3px 0 0; }
.late .bar i { background: var(--astra-open); }
.slot .x { font-size: 12px; text-align: center; }

.trio { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 20px; align-items: start; }
.trio .panel { margin: 0; }
.pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.big b { display: block; font-size: 30px; line-height: 1.1; font-weight: 600; }
.lines, .solid, .decisions, .moves { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.lines li { display: flex; justify-content: space-between; gap: 12px; }
.ages li { display: grid; grid-template-columns: 7.5em minmax(30px, 1fr) 2em minmax(0, 7em); align-items: center; gap: 10px; }
.ages b { text-align: right; }
.cat { font-size: 13px; }
.meter { display: block; height: 10px; }
.meter i { display: block; height: 100%; min-width: 0; background: var(--astra-open); border-radius: 0 3px 3px 0; }
.meter.wide { height: 6px; background: var(--astra-hover); border-radius: 3px; margin-top: 4px; }
.meter i.plain { background: var(--astra-text); border-radius: 3px; }
.lab { display: flex; justify-content: space-between; gap: 12px; }
.decisions li, .moves li { display: grid; gap: 2px; }
.moves { margin-top: 10px; }
tbody th { font-weight: 400; text-align: left; }

@media (max-width: 520px) { .slot .x { font-size: 10px; } .push { margin-left: 0; } }
@media print {
  .controls { display: none; }
  .panel, .figure { break-inside: avoid; }
  .panel + .panel, .panel + .figures, .figures + .panel, .trio + .panel, .panel + .trio { margin-top: 10px; }
  .figures, .trio { gap: 10px; grid-template-columns: repeat(4, 1fr); }
  .trio { grid-template-columns: repeat(3, 1fr); }
  .slot { grid-template-rows: auto 60px auto; }
  .standing { font-size: 17px; max-width: none; }
  .figure b, .big b { font-size: 22px; }
  .figures .figure, .trio .panel { margin: 0; }
  .meter i, .slot .bar i { print-color-adjust: exact; }
}
.share { display: grid; gap: 8px; margin-bottom: 14px; }
.share p { margin: 0; max-width: 75ch; }
.share .input { width: 100%; max-width: 640px; }
</style>

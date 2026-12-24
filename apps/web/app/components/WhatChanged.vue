<script setup lang="ts">
import { CAUSE_LABEL, FACT_QUESTION, type RegressionView } from '~/utils/scans'
import { requestLabel } from '~/utils/fixes'

/** Why a rule that was Not a finding is now proposed Open: facts from git and the database, never the model's guess (spec 8.1). */
const props = defineProps<{ regression: RegressionView }>()
const { when } = useWhen()
const has = (c: RegressionView['causes'][number]) => props.regression.causes.includes(c)
const short = (sha: string) => sha.slice(0, 7)
const subject = (message: string) => message.split('\n')[0] ?? ''
const same = computed(() => props.regression.fromCommit === props.regression.toCommit)
const range = computed(() => (!props.regression.fromCommit ? '' : same.value ? `at ${short(props.regression.toCommit)}, the same commit as the earlier answer` : `between ${short(props.regression.fromCommit)} and ${short(props.regression.toCommit)}`))
</script>

<template>
  <section class="what-changed" aria-labelledby="changed-h">
    <h2 id="changed-h">What changed</h2>
    <p class="lead">This rule was Not a finding and the scan now proposes Open.</p>
    <ul class="causes" aria-label="Causes">
      <li v-for="c in regression.causes" :key="c" class="tag" :data-tone="c === 'nothing_relevant_changed' ? 'warn' : undefined">{{ CAUSE_LABEL[c] }}</li>
    </ul>

    <p v-if="!regression.compared" class="notice" role="status">
      {{ regression.fromCommit ? 'The code host could not compare the two commits, so it is not known whether the code changed.' : 'The earlier answer was set by hand with no commit recorded, so the code cannot be compared.' }}
      Check the evidence carefully.
    </p>
    <p v-else-if="has('nothing_relevant_changed')" class="notice" role="status">
      <strong>{{ same ? `The scan read the repository ${range}; no rule text or profile answer changed either.` : `No cited code, rule text or profile answer changed ${range}.` }}</strong>
      The same question got a different answer, so check the evidence carefully. The scan's confidence is held at medium or lower.
      <template v-if="regression.modelChanged">The earlier scan used {{ regression.modelFrom }}; this one used {{ regression.modelTo }}.</template>
      <template v-else-if="regression.modelTo">Both scans used {{ regression.modelTo }}.</template>
      <template v-if="regression.packChanged"> The rule pack also changed between the scans.</template>
    </p>

    <template v-if="regression.commits.length">
      <h3>{{ has('code_changed') ? 'Commits that touched the cited files' : 'Commits that changed dependencies or configuration' }} <span class="muted">{{ range }}</span></h3>
      <ul class="commits">
        <li v-for="c in regression.commits" :key="c.sha">
          <p class="c-head">
            <a v-if="c.url" :href="c.url" class="mono" target="_blank" rel="noopener noreferrer">{{ short(c.sha) }}</a><span v-else class="mono">{{ short(c.sha) }}</span>
            <span class="c-subject">{{ subject(c.message) }}</span>
          </p>
          <p class="muted c-meta">
            {{ c.author }}, {{ when(c.date) }}<template v-if="c.prNumber">, <a v-if="c.prUrl" :href="c.prUrl" target="_blank" rel="noopener noreferrer">{{ requestLabel(regression.requestName, c.prNumber) }}</a><template v-else>{{ requestLabel(regression.requestName, c.prNumber) }}</template></template>
          </p>
          <p class="mono c-files">{{ c.files.filter((f) => regression.relevantFiles.includes(f)).join(', ') }}</p>
        </li>
      </ul>
    </template>

    <template v-if="has('stig_changed')">
      <h3>The rule's check text changed <span class="muted">This is outside the team's control.</span></h3>
      <TextDiff v-if="regression.ruleText" :from="regression.ruleText.before" :to="regression.ruleText.after" />
    </template>

    <template v-if="has('profile_changed')">
      <h3>System profile answers that changed</h3>
      <ul class="facts"><li v-for="f in regression.changedFacts" :key="f">{{ FACT_QUESTION[f] ?? f }}</li></ul>
    </template>
  </section>
</template>

<style scoped>
.what-changed { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; border-left: 3px solid var(--astra-open); padding-left: 14px; }
h2, h3, p { margin: 0; }
h3 { font-size: 14px; margin-top: 4px; }
h3 .muted { font-weight: 400; margin-left: 6px; }
.causes { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.causes .tag { margin-left: 0; }
.notice { margin: 0; }
.commits, .facts { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.commits li { border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); padding: 8px 12px; min-width: 0; }
.c-head { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; }
.c-subject { min-width: 0; overflow-wrap: anywhere; font-weight: 500; }
.c-meta { font-size: 13px; }
.c-files { font-size: 12.5px; overflow-wrap: anywhere; }
</style>

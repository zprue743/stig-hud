<script setup lang="ts">
import { MARKING_PRESETS, resolveMarking, type MarkingInput } from '@astra/core'

useHead({ title: 'Installation settings' })
const api = useApi()
const { load } = useSession()
const { data: settings, refresh } = await useFetch('/api/settings')

const presetOptions = [...Object.entries(MARKING_PRESETS).map(([value, p]) => ({ value, label: p.label })), { value: 'custom', label: 'Custom text' }]
const m = settings.value?.marking ?? {}
const marking = reactive({
  preset: m.text ? 'custom' : (m.preset ?? 'unclassified'),
  text: m.text ?? '',
  caveat: m.caveat ?? '',
  background: m.background ?? MARKING_PRESETS.unclassified.background,
  position: m.position ?? 'top',
})
const markingInput = computed<MarkingInput>(() => ({
  ...(marking.preset === 'custom' ? { text: marking.text, background: marking.background } : { preset: marking.preset as keyof typeof MARKING_PRESETS }),
  ...(marking.caveat.trim() ? { caveat: marking.caveat.trim() } : {}),
  position: marking.position as 'top' | 'top-bottom' | 'off',
}))
const preview = computed(() => {
  try {
    return { marking: resolveMarking(markingInput.value), error: '' }
  } catch (e) {
    return { marking: null, error: (e as Error).message }
  }
})

const idle = ref(String(settings.value?.sessionIdleMinutes ?? 15))
const INTERVALS = ['30', '60', '90']
const stored = settings.value?.reviewIntervalDays
const intervalChoice = ref(stored === null ? 'off' : INTERVALS.includes(String(stored)) ? String(stored) : 'custom')
const customDays = ref(String(stored ?? 90))
const intervalOptions = [{ value: '30', label: '30 days' }, { value: '60', label: '60 days' }, { value: '90', label: '90 days' }, { value: 'custom', label: 'Custom' }, { value: 'off', label: 'Off' }]

const busy = ref('')
const saved = ref('')
const error = ref('')
async function save(what: string, body: Record<string, unknown>) {
  busy.value = what
  saved.value = ''
  error.value = ''
  try {
    await api('/api/settings', { method: 'PUT', body })
    await Promise.all([refresh(), load()])
    saved.value = what
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = ''
  }
}
const saveMarking = () => save('marking', { marking: markingInput.value })
const saveSession = () => save('session', { sessionIdleMinutes: Number(idle.value) })
const saveInterval = () => save('interval', { reviewIntervalDays: intervalChoice.value === 'off' ? null : Number(intervalChoice.value === 'custom' ? customDays.value : intervalChoice.value) })
</script>

<template>
  <div>
    <p v-if="error" class="notice error-text" role="alert">{{ error }}</p>

    <section class="panel stack" aria-labelledby="marking-h">
      <h2 id="marking-h">Marking banner</h2>
      <p v-if="settings?.markingLocked" class="notice">The banner is set by <code>ASTRA_BANNER_TEXT</code> in this installation's environment and cannot be changed here.</p>
      <template v-else>
        <p class="muted">Shown on every page, in exports and on the PDF report.</p>
        <div class="row top">
          <div class="field"><span class="label">Marking</span><AppSelect v-model="marking.preset" :options="presetOptions" label="Marking" /></div>
          <template v-if="marking.preset === 'custom'">
            <GhostField class="field">
              <GhostFieldLabel>Text</GhostFieldLabel>
              <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="marking.text" class="input wide" maxlength="80" /></GhostFieldControl>
            </GhostField>
            <div class="field"><label for="banner-color">Color</label><input id="banner-color" v-model="marking.background" type="color" class="color"></div>
          </template>
          <GhostField class="field">
            <GhostFieldLabel>Caveat (optional)</GhostFieldLabel>
            <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="marking.caveat" class="input" maxlength="40" placeholder="NOFORN" /></GhostFieldControl>
          </GhostField>
          <div class="field">
            <span class="label">Where</span>
            <AppSelect v-model="marking.position" :options="[{ value: 'top', label: 'Top' }, { value: 'top-bottom', label: 'Top and bottom' }, { value: 'off', label: 'Off' }]" label="Where the banner shows" />
          </div>
        </div>
        <div>
          <p class="muted">Preview</p>
          <MarkingBanner v-if="preview.marking && preview.marking.position !== 'off'" :marking="preview.marking" place="top" />
          <p v-else-if="preview.error" class="error-text">{{ preview.error }}</p>
          <p v-else class="muted">No banner is shown.</p>
        </div>
        <div class="actions">
          <GhostButton class="btn" data-variant="primary" :loading="busy === 'marking'" :disabled="!!preview.error" @click="saveMarking">Save banner</GhostButton>
          <span v-if="saved === 'marking'" class="muted" role="status">Saved.</span>
        </div>
      </template>
    </section>

    <section class="panel stack" aria-labelledby="review-h">
      <h2 id="review-h">Re-review of answers entered by hand</h2>
      <p class="muted">A Not a finding answer that a person set by hand comes up for another look after this long. Teams can set their own interval; this is the default. Changing it recalculates the due dates of answers that use the default.</p>
      <div class="row">
        <AppSelect v-model="intervalChoice" :options="intervalOptions" label="Review interval" />
        <GhostInput v-if="intervalChoice === 'custom'" v-model="customDays" class="input narrow" inputmode="numeric" aria-label="Days (1 to 730)" />
        <span v-if="intervalChoice === 'custom'" class="muted">days (1 to 730)</span>
      </div>
      <div class="actions">
        <GhostButton class="btn" data-variant="primary" :loading="busy === 'interval'" @click="saveInterval">Save interval</GhostButton>
        <span v-if="saved === 'interval'" class="muted" role="status">Saved.</span>
      </div>
    </section>

    <section class="panel stack" aria-labelledby="session-h">
      <h2 id="session-h">Sessions and sign-in</h2>
      <div class="row">
        <GhostField class="field">
          <GhostFieldLabel>Sign out after this many idle minutes</GhostFieldLabel>
          <GhostFieldControl v-slot="f"><GhostInput v-bind="f" v-model="idle" class="input narrow" inputmode="numeric" /></GhostFieldControl>
        </GhostField>
      </div>
      <div class="actions">
        <GhostButton class="btn" data-variant="primary" :loading="busy === 'session'" @click="saveSession">Save timeout</GhostButton>
        <span v-if="saved === 'session'" class="muted" role="status">Saved.</span>
      </div>
      <dl class="facts">
        <dt>Sign-in mode</dt><dd>{{ settings?.authMode === 'oidc' ? 'OIDC' : settings?.authMode === 'dev' ? 'Development (type a name)' : 'GitHub' }}. Set by <code>ASTRA_AUTH_MODE</code>.</dd>
        <dt>STIG sources</dt><dd>{{ settings?.stigSources.join(', ') }}. Set by <code>ASTRA_STIG_SOURCES</code>.</dd>
      </dl>
    </section>
  </div>
</template>

<style scoped>
.top { align-items: flex-start; }
.narrow { width: 90px; }
.color { width: 56px; height: var(--astra-input-h); padding: 2px; border: 1px solid var(--astra-line-strong); border-radius: var(--astra-radius-control); background: var(--astra-panel); }
.facts { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; }
.facts dt { color: var(--astra-muted); }
.facts dd { margin: 0; }
</style>

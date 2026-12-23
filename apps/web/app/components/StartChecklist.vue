<script setup lang="ts">
const props = defineProps<{ repositoryId: string; canImport: boolean }>()
const emit = defineEmits<{ created: [result: { checklistId: string; note?: string }] }>()
const api = useApi()

interface Version { id: string; slug: string; title: string; version: number; release: number; ruleCount: number }
const { data: library } = await useFetch<{ versions: Version[] }>('/api/library', { key: 'library-versions', default: () => ({ versions: [] }) })
const options = computed(() => library.value.versions.map((v) => ({ value: v.id, label: `${v.slug.toUpperCase()} STIG V${v.version}R${v.release} (${v.ruleCount} rules)` })))
const versionId = ref('')
watchEffect(() => { if (!versionId.value && options.value[0]) versionId.value = options.value[0].value })

const busy = ref<'new' | 'file' | ''>('')
const error = ref('')
const files = ref<File[]>([])

async function startNew() {
  busy.value = 'new'
  error.value = ''
  try {
    const r = await api<{ id: string }>('/api/checklists', { method: 'POST', body: { repositoryId: props.repositoryId, versionId: versionId.value } })
    emit('created', { checklistId: r.id })
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = ''
  }
}

interface FromFile { checklistId: string; matched: number; unmatched: string[]; flagged: string[]; upgradeAvailable: boolean; skippedStigs: string[] }
async function fromFile(list: File[]) {
  const file = list[0]
  files.value = []
  if (!file) return
  busy.value = 'file'
  error.value = ''
  try {
    const body = new FormData()
    body.append('repositoryId', props.repositoryId)
    body.append('file', file)
    const r = await api<FromFile>('/api/checklists/from-file', { method: 'POST', body })
    const parts = [`Imported ${r.matched} rules from ${file.name}.`]
    if (r.unmatched.length) parts.push(`${r.unmatched.length} rules in the file are not in this STIG release and were left out: ${r.unmatched.slice(0, 8).join(', ')}${r.unmatched.length > 8 ? ' and more' : ''}.`)
    if (r.flagged.length) parts.push(`${r.flagged.length} rules have changed since the file was made and are flagged for another look.`)
    if (r.skippedStigs.length) parts.push(`Skipped, because the library does not have them: ${r.skippedStigs.join(', ')}.`)
    emit('created', { checklistId: r.checklistId, note: parts.join(' ') })
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = ''
  }
}
function onReject() {
  error.value = 'Choose one .ckl or .cklb file of up to 25 MB.'
}
</script>

<template>
  <section class="panel" aria-labelledby="start-h">
    <h2 id="start-h">This repository has no checklist yet</h2>
    <p v-if="!canImport" class="muted">A reviewer or team lead can start one.</p>
    <template v-else>
      <p v-if="options.length === 0" class="notice">The STIG library is empty. An admin needs to load a STIG release before a checklist can be started.</p>
      <div class="choices">
        <div class="choice stack">
          <h3>Start a new checklist</h3>
          <p class="muted">Every rule starts as Not reviewed.</p>
          <AppSelect v-model="versionId" :options="options" label="STIG release" placeholder="Choose a release" />
          <div><GhostButton class="btn" data-variant="primary" :loading="busy === 'new'" :disabled="!versionId || busy !== ''" @click="startNew">Start checklist</GhostButton></div>
        </div>
        <div class="choice stack">
          <h3>Import an existing checklist</h3>
          <p class="muted">A .ckl or .cklb file from STIG Viewer. The checklist is created with the file's answers already filled in.</p>
          <GhostFileUpload :model-value="files" accept=".ckl,.cklb,.xml,.json" :max-files="1" :max-file-size="25 * 1024 * 1024" :disabled="busy !== ''" @update:model-value="fromFile" @reject="onReject">
            <GhostFileUploadDropzone v-slot="{ dragging }">
              <div class="drop" :data-dragging="dragging || undefined">
                <span>{{ busy === 'file' ? 'Importing…' : 'Drop a file here, or' }}</span>
                <GhostFileUploadTrigger class="btn">Choose a file</GhostFileUploadTrigger>
              </div>
            </GhostFileUploadDropzone>
          </GhostFileUpload>
        </div>
      </div>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    </template>
  </section>
</template>

<style scoped>
.choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 16px; margin: 12px 0; }
.choice { border: 1px solid var(--astra-line); border-radius: var(--astra-radius-panel); padding: 16px; align-content: start; }
h3 { font-size: 15px; font-weight: 650; }
.drop { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 10px; min-height: 96px; padding: 14px; border: 1.5px dashed var(--astra-line-strong); border-radius: var(--astra-radius-panel); color: var(--astra-muted); cursor: pointer; }
.drop[data-dragging] { border-color: var(--astra-accent); background: var(--astra-hover); color: var(--astra-text); }
</style>

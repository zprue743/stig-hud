<script setup lang="ts">
import '@fontsource-variable/public-sans'
import '@fontsource-variable/unbounded'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import './theme/astra.generated.css'
import '@ghostvue/themes/recipes/select.css'
import '@ghostvue/themes/recipes/dialog.css'
import '@ghostvue/themes/recipes/diff.css'
import '@ghostvue/themes/recipes/progress.css'
import '@ghostvue/themes/recipes/spinner.css'
import './theme/astra.css'

useHead({ titleTemplate: (t) => (t ? `${t} · ASTRA` : 'ASTRA') })
</script>

<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>

# GhostVue feedback

Notes for the GhostVue team from building ASTRA: friction, gaps, and things we built ourselves because GhostVue did not have them. The project owner passes this file on to the GhostVue team. Clear it only when the owner asks.

How to add an entry: put it under "New, not sent yet", newest first, one entry per issue, with the GhostVue version, what we were doing, what got in the way, what we did instead, and what would have helped. If a workaround was built in this repo, give its path so it can be deleted when GhostVue ships the feature.

When the file has been passed on, move the entries under "New, not sent yet" to a "Sent to the GhostVue team, <date>" section and keep them. A sent entry goes away only when a GhostVue release makes its workaround unnecessary, or when the file is cleared. If a sent entry needs more detail, add a new entry that names it, so the addition is not missed.

Last cleared: 2026-12-23.

## New, not sent yet

### A quieter motionIntensity makes spinners and progress loops run faster

- **Version:** 0.8.0. **Doing:** a theme from `defineTheme` with `motionIntensity: 0.6`, using the spinner and progress recipes.
- **In the way:** `--ghost-action-spinner-duration` is `700ms * motionIntensity`, so a theme that asks for less motion gets a spinner that turns once every 420ms and an indeterminate bar that crosses at the same speed. The `active` band crosses in 840ms on the standard easing, which reads as a quick flick, not a steady sweep. The reduced-motion pulse is also 420ms, which is quicker than the full-motion default. The bundled themes are already corrected through `--_ghost-progress-intensity-baseline`, but `defineTheme` leaves that at 1 and has no option for it.
- **Did instead:** `apps/web/app/theme/astra.css` sets the token on `.ghost-spinner` and `.ghost-progress`, and the duration and easing of the two progress loops.
- **Would help:** leaving looping animations out of the intensity scale (or slowing them as intensity drops) for custom themes too, a linear easing for the `active` band, and a slow pulse under reduced motion.

### A select menu that is cut to fit touches the window edge

- **Version:** 0.8.0. **Doing:** a long model list on a phone (`apps/web/app/pages/admin/providers.vue`).
- **In the way:** `--ghost-select-available-height` is the room right up to the edge of the window, so a capped menu sits flush against it and looks cut off (we measured its top 0.016 pixels above the window).
- **Did instead:** `apps/web/app/components/AppSelect.vue` takes 8 pixels off the available height.
- **Would help:** a small margin in the measurement, or a `padding` option for it on `GhostSelectContent`.

### The drawer's close button in GhostNavigationShell cannot be the app's own button

- **Version:** 0.8.0. **Doing:** the phone menu (`apps/web/app/components/AppShell.vue`).
- **In the way:** `GhostNavigationShellPanel` draws the close button itself, always before the navigation. The `close` slot replaces only its text, and no class or attribute can be put on it, so an app that styles buttons with a class has to repeat that style.
- **Did instead:** the look of `.btn` is written again for `.ghost-navigation-shell-close` in that component.
- **Would help:** an `as` or a class for the close button, or a way to leave it out and place `GhostDrawerClose` in the panel.

### GHOST124 is logged for scoped styles, which the app cannot avoid

- **Version:** 0.7.0 and 0.8.0. **Doing:** server rendering a page whose component has `<style scoped>` and holds a `GhostSelect` or `GhostDialog`.
- **In the way:** the server log says "GhostSelect renders no element, so the attributes passed to it (data-v-1cd4cd86) are dropped". Vue adds that attribute, not the app, so there is nothing to fix, and one page can log it many times. It shows only when `NODE_ENV` is not `production`.
- **Did instead:** nothing.
- **Would help:** leaving `data-v-*` attributes out of the check.

## Sent to the GhostVue team, 2026-12-24

Reviewed against 0.8.0 on 2026-12-25. Entries it solved are gone, and entries it solved in part say what is left.

### Unstyled GhostButton shows no movement while loading

- **Version:** 0.7.0, still so in 0.8.0. (The `GhostProgress` half of this entry is solved: the recipe has the bar, and 0.8.0 added `active`.)
- **In the way:** the unstyled `GhostButton` with `loading` sets `data-state="loading"` and `aria-busy` but draws nothing, so a pressed button looks merely disabled.
- **Did instead:** the ring in `.btn[data-state='loading']` in `apps/web/app/theme/astra.css`.
- **Would help:** a small structural stylesheet for the unstyled layer with the loading animation and its reduced-motion form.

### With the Nuxt module's unstyled components, a recipe stylesheet silently does nothing

- **Version:** 0.7.0. **Doing:** using the unstyled layer everywhere, then importing `@ghostvue/themes/recipes/select.css` and `dialog.css` for the two components whose popups are not worth restyling by hand.
- **In the way:** the recipes select `.ghost-select-trigger` and friends, and only the themed wrappers add those classes; the unstyled parts carry `data-part` only. Nothing warns, the trigger just renders as a bare button. The fix (import the parts from `@ghostvue/themes/components`) is in a code comment in `components.js`, not in the docs page for recipes.
- **Did instead:** `apps/web/app/components/AppSelect.vue` and `ConfirmDialog.vue` import their parts from `@ghostvue/themes/components` explicitly, which shadows the module's auto-import for those files.
- **Would help:** a line in the recipes docs saying which import the recipes need, or recipes that also match `[data-part]` under a `.ghost-theme` root, or a module option to auto-import the themed wrapper for chosen components.

### defineTheme colors do not turn light on paper

- **Version:** 0.7.0, narrowed in 0.8.0. 0.8.0 added `overrides` and `ink: 'tinted'`, which cover the exact colors this entry first asked for.
- **In the way:** a person who chose dark has `data-ghost-mode="dark"` on the page, and the generated sheet keeps that mode on paper; only an unset mode prints light. ASTRA always prints light. Our pinned tokens use `light-dark()`, so one `color-scheme: light` rule in print turns them all. Colors set through `overrides` are written per mode and would print dark.
- **Did instead:** kept about twenty pinned `--ghost-*` tokens in `apps/web/app/theme/astra.css` and did not move them to `overrides`.
- **Would help:** an option on `defineTheme` to print light whatever the mode, or output that uses `light-dark()`.

### Code block cannot start at a given line or mark lines

Scan evidence is a quote from a file: it has to show the file's own line numbers (starting at, say, line 40) and mark the quoted lines. Checked `GhostCodeBlock`: it takes the raw `code`, a title, a language label, copy and fold options, but has no option for the first line number and none for marked lines.

Workaround: `apps/web/app/components/EvidenceCode.vue` renders the lines itself, with the number column, the mark and a screen-reader label for quoted lines.

Would help: `startLine` and `highlightLines` (or a per-line slot) on `GhostCodeBlock`.

### A status-only stepper cannot say that no step is current

- **Version:** 0.7.0, checked again in 0.8.0. `navigation="none"` is the display-only mode this entry first asked for; we had missed it.
- **In the way:** `GhostStepper` always has a current step. Work that is still queued, or a scan that has finished, has none. Leaving `modelValue` out marks the first step as current, and passing a value that is not a step logs GHOST027.
- **Did instead:** `apps/web/app/components/LiveSteps.vue`, an ordered list with `aria-current="step"`, hidden status text and a moving bar on the step under way.
- **Would help:** `model-value` of `null` meaning "no step is current" when `navigation` is `none`.

### Charts in the report are still drawn by hand

- **Version:** first written for 0.7.0. 0.8.0 has `GhostBarChart` (stacked columns) and `GhostLineChart` (which was already in 0.7.0; we had missed it), chart color tokens, and one tooltip for many triggers. That covers what this entry and the one about chart tooltips asked for.
- **Still ours:** `apps/web/app/components/StackedColumns.vue`, `apps/web/app/components/TrendLine.vue` and the bar rows in `apps/web/app/components/ReportView.vue`. Moving them changes how the report looks and prints, so it is a change of its own.
- **Would help:** a themed recipe for `GhostBarChart`, including print.

### GhostDiff cannot show a diff that is already computed

- **Version:** 0.8.0, which added `GhostDiff`. It now shows changed rule text (`apps/web/app/components/TextDiff.vue`).
- **In the way:** `GhostDiff` takes two whole texts. The fix page gets hunks from the server, so that a page does not download every changed file twice to show a few lines.
- **Did instead:** kept `apps/web/app/components/DiffView.vue` for the fix page.
- **Would help:** a `hunks` prop as an alternative to `before` and `after`: the first line number on each side and the lines with their sign.


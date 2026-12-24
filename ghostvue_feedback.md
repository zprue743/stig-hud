# GhostVue feedback

Notes for the GhostVue team from building ASTRA: friction, gaps, and things we built ourselves because GhostVue did not have them. The project owner passes this file on to the GhostVue team. Clear it only when the owner asks.

How to add an entry: put it under "New, not sent yet", newest first, one entry per issue, with the GhostVue version, what we were doing, what got in the way, what we did instead, and what would have helped. If a workaround was built in this repo, give its path so it can be deleted when GhostVue ships the feature.

When the file has been passed on, move the entries under "New, not sent yet" to a "Sent to the GhostVue team, <date>" section and keep them. A sent entry goes away only when a GhostVue release makes its workaround unnecessary, or when the file is cleared. If a sent entry needs more detail, add a new entry that names it, so the addition is not missed.

Last cleared: 2026-12-23.

## New, not sent yet

Nothing yet.

## Sent to the GhostVue team, 2026-12-24

### GhostSelect does not size its menu, and opens with the chosen option out of sight

- **Version:** 0.7.0. **Doing:** a select with about fifty options in groups (`apps/web/app/pages/admin/providers.vue`).
- **In the way:** the select recipe lets the menu grow to nearly the whole window, whatever room there is above or below the button. Flip only picks a side, so the menu runs off the window. It is centered on the button and as wide as its longest option, with no way to match the button. A long list also opens at its start: the chosen option gets focus but is not scrolled to. Checked the props of `GhostSelectContent` (`placement`, `offset`, `flip`, `shift`, `strategy`), `recipes/select.css` and the date picker, which does have an available-height variable, but an internal one.
- **Did instead:** `apps/web/app/components/AppSelect.vue` measures the button when the menu opens, caps the menu at just under half the window (that always fits on one side), scrolls to the chosen option, keeps the group label in view, and makes the button as wide as its longest option.
- **Would help:** `--ghost-select-available-height` and `--ghost-select-trigger-width` on the content, with the recipe using both; scrolling the chosen option into view on open; `bottom-start` as the themed default.

### Unstyled GhostButton and GhostProgress show no movement

- **Version:** 0.7.0. **Doing:** showing that work is under way: a button while its request runs, and a bar for work whose length is not known yet.
- **In the way:** `GhostButton` with `loading` sets `data-state="loading"` and `aria-busy` but draws nothing, so a pressed button looks merely disabled. `GhostProgress` with no value sets `data-state="indeterminate"`, and its indicator has no size, color or movement. The recipes hold both animations, but only for the themed wrappers. There is also no way to show that a bar with a value is still moving, and no component for named steps. Checked the props and types of `GhostButton`, `GhostProgress` and `GhostSpinner`, `recipes/progress.css` and `recipes/button.css`.
- **Did instead:** the ring in `.btn[data-state='loading']` and the bar in `.live-bar`, both in `apps/web/app/theme/astra.css`; `apps/web/app/components/LiveProgress.vue` (spinner, label, count, bar and running clock together) and `LiveSteps.vue` (named steps with the current one moving).
- **Would help:** a small structural stylesheet for the unstyled layer with the loading and indeterminate animations and their reduced-motion forms, an `active` state on `GhostProgress` for a bar that has a value and is still working, and a steps component.

### No icon component or icon set

- **Version:** 0.7.0. **Doing:** a navigation rail with an icon beside each label, an icon-only theme switch and an icon-only sign-out button.
- **In the way:** GhostVue has no icon primitive. Checked the component manifests in `@ghostvue/mcp` (nothing named icon, glyph or symbol) and the examples; buttons and links take any slot content but nothing supplies or sizes an icon.
- **Did instead:** `apps/web/app/components/AppIcon.vue`, fifteen line icons drawn as inline SVG paths, decorative only (`aria-hidden`), colored with `currentColor`.
- **Would help:** a small `GhostIcon` that takes a name or an SVG path, sets `aria-hidden` and `focusable="false"`, and sizes with the control it sits in; an icon-only button recipe that insists on an accessible name.

### A translucent surface color breaks popups that reuse the surface token

- **Version:** 0.7.0. **Doing:** glass panels, where the panel color is mostly transparent.
- **In the way:** the select and dialog recipes paint their popups with `--ghost-surface-subtle-bg`, the same token a page would naturally use for panels. Pointing it at a translucent color makes menus and dialogs see-through.
- **Did instead:** two tokens in `apps/web/app/theme/astra.css`: `--astra-panel` (glass, used by page panels) and `--astra-panel-solid` (opaque, pinned to `--ghost-surface-subtle-bg` for anything that floats).
- **Would help:** a separate token for floating surfaces (`--ghost-surface-overlay-bg`), which recipes for popups, menus and dialogs use.

### startThemeTransition cannot return to "follow the system"

- **Version:** 0.7.0. **Doing:** a three-way Light, Dark, System toggle.
- **In the way:** `startThemeTransition(element, mode)` accepts only `'light' | 'dark'`. System mode means removing `data-ghost-mode`, which the helper cannot do, so one of the three switches would not cross-fade.
- **Did instead:** a few lines around `document.startViewTransition` in `apps/web/app/composables/useThemeMode.ts`.
- **Would help:** accept `'system'` (or `null`) to clear the attribute.

### With the Nuxt module's unstyled components, a recipe stylesheet silently does nothing

- **Version:** 0.7.0. **Doing:** using the unstyled layer everywhere, then importing `@ghostvue/themes/recipes/select.css` and `dialog.css` for the two components whose popups are not worth restyling by hand.
- **In the way:** the recipes select `.ghost-select-trigger` and friends, and only the themed wrappers add those classes; the unstyled parts carry `data-part` only. Nothing warns, the trigger just renders as a bare button. The fix (import the parts from `@ghostvue/themes/components`) is in a code comment in `components.js`, not in the docs page for recipes.
- **Did instead:** `apps/web/app/components/AppSelect.vue` and `ConfirmDialog.vue` import their parts from `@ghostvue/themes/components` explicitly, which shadows the module's auto-import for those files.
- **Would help:** a line in the recipes docs saying which import the recipes need, or recipes that also match `[data-part]` under a `.ghost-theme` root, or a module option to auto-import the themed wrapper for chosen components.

### `@ghostvue/themes/components` cannot be loaded by Node during server rendering

- **Version:** 0.7.0. **Doing:** importing themed parts from `@ghostvue/themes/components` in a Nuxt page rendered on the server.
- **In the way:** the built server failed with `ERR_MODULE_NOT_FOUND: .../@ghostvue/themes/dist/generated/tokens`. The package's built files import siblings without a file extension (`from './generated/tokens'`), which Node's ES module loader rejects, and Nitro leaves the package external by default.
- **Did instead:** `build: { transpile: ['@ghostvue/themes'] }` in `apps/web/nuxt.config.ts`, so the package is bundled.
- **Would help:** emit `.js` extensions in relative imports, or have `@ghostvue/nuxt` add the package to `build.transpile`.

### defineTheme cannot set exact surface, text or border colors

- **Version:** 0.7.0. **Doing:** building the ASTRA theme from an approved palette (specific ground, panel, line and text colors in both modes).
- **In the way:** `defineTheme` takes seeds (`primary`, `neutralTint`, status seeds) and derives everything else. `surface.fg`, `text.default` and `border.focus` come out as slate (`#0f172a` light, `#f8fafc` dark) whatever `neutralTint` is, and `info` stays blue. There is no input for a surface or text color, or for separate light and dark values.
- **Did instead:** generate the sheet with `defineTheme` (`apps/web/app/theme/astra.theme.ts`, output in `astra.generated.css`) and then pin about twenty `--ghost-*` tokens to the palette in `apps/web/app/theme/astra.css`.
- **Would help:** optional `overrides: { 'surface.bg': { light, dark }, ... }` on `defineTheme`, checked by the same contrast pass, and text and focus colors that follow `neutralTint`.

### Component lookups need a running MCP host

- **Version:** 0.7.0 (`@ghostvue/mcp`). **Doing:** looking up props, slots and examples from a coding agent session that has no way to attach an MCP server.
- **In the way:** the data is all in the package (`dist/assets`), but the only interface is MCP over stdio. `ghostvue-mcp --help` prints nothing.
- **Did instead:** read `manifest.json`, `examples/sources` and `docs/pages.json` from the installed package directly. Nothing was built in this repo.
- **Would help:** plain commands on the same binary, for example `ghostvue-mcp get-component GhostSelect` and `ghostvue-mcp get-examples select/basic`, printing the same JSON the tools return.

### GhostHoverCardTrigger rendered as a link is announced as a button

- **Version:** 0.7.0. **Doing:** the rule strip, where each cell is a link to a rule and shows a preview card on hover or focus (`apps/web/app/components/RuleStrip.vue`).
- **In the way:** `<GhostHoverCardTrigger as="a" href="...">` renders `role="button"`, so a screen reader and `getByRole('link')` no longer see a link. The docs describe the trigger as "link or element", and the key handling already treats an anchor with `href` as a link.
- **Did instead:** pass `role="link"` on each trigger.
- **Would help:** leave the native role alone when `as` is `a` with an `href`.

### One hover card per trigger is heavy for a dense grid

- **Version:** 0.7.0. **Doing:** the same strip, 286 cells.
- **In the way:** each cell needs its own `GhostHoverCard` root, trigger and content, so the page mounts 286 roots to show one card at a time. Checked: `GhostHoverCard` has no shared or "provider" form, and `GhostHoverCardContent` cannot be anchored to an element chosen at runtime.
- **Did instead:** one root per cell. It works and the closed content is not mounted, so the cost is the roots and triggers only.
- **Would help:** a group form (like the tooltip provider) with one card that re-anchors to whichever trigger is active, or an `anchor` prop on the content.

### GhostFileUploadDropzone cannot wrap a whole page

- **Version:** 0.7.0. **Doing:** dropping a CKL or CKLB anywhere on the checklist page to open the merge preview.
- **In the way:** the dropzone opens the file picker when a non-interactive area inside it is clicked, and that cannot be turned off, so wrapping the page in it would open the picker on any stray click.
- **Did instead:** native `dragenter`, `dragover` and `drop` handlers on the page root in `apps/web/app/pages/repos/[repo]/checklist/index.vue`, with `GhostFileUpload` and its trigger for the button. The dropzone is used as intended on the start panel (`StartChecklist.vue`).
- **Would help:** a `clickToOpen` prop (default true) on the dropzone.

### Hover card does nothing on a touch screen

`GhostHoverCard` opens on hover and on keyboard focus. A tap on the trigger does not open it, so on a phone the content is unreachable unless the app builds a second path. Checked: the hover-card props (`open`, `openDelay`, `closeDelay`) and the examples; there is no touch or "open on tap" option, and switching one card between controlled and uncontrolled per input type is awkward with 286 of them.

Workaround: `apps/web/app/components/RuleStrip.vue` notes the pointer type on `pointerdown` and, for touch, shows the same card content in a panel under the strip instead of following the link.

Would help: an option for the trigger to open the card on tap (first tap opens, the link inside the card navigates), or a documented pattern for it.

### No responsive navigation shell or breakpoint helper

There is no component for the common "side rail on a wide screen, menu button and drawer on a narrow one" layout, and no breakpoint composable or tokens. Checked: the component list (drawer, toolbar, menubar, tabs, scroll-area) and the theme tokens.

Workaround: `apps/web/app/components/AppShell.vue` renders the rail content twice (`ShellRail.vue`), once in an `aside` hidden below 900 pixels by a media query and once inside `GhostDrawer`, and closes the drawer on route change by hand. The drawer itself worked well.

Would help: a navigation shell built on the drawer, or at least a `closeOnNavigate` option on the drawer and shared breakpoint tokens.

### Control sizes do not grow for touch

Controls take their height from `--ghost-control-size-*-min`, which is fine, but nothing raises them on a coarse pointer, so every app has to remember the 44 pixel rule itself.

Workaround: `apps/web/app/theme/astra.css` raises the control height tokens inside `@media (pointer: coarse)`.

Would help: a theme option, or documentation of the tokens to override for touch.

### Code block cannot start at a given line or mark lines

Scan evidence is a quote from a file: it has to show the file's own line numbers (starting at, say, line 40) and mark the quoted lines. Checked `GhostCodeBlock`: it takes the raw `code`, a title, a language label, copy and fold options, but has no option for the first line number and none for marked lines.

Workaround: `apps/web/app/components/EvidenceCode.vue` renders the lines itself, with the number column, the mark and a screen-reader label for quoted lines.

Would help: `startLine` and `highlightLines` (or a per-line slot) on `GhostCodeBlock`.

### Stepper is for moving between steps, not for showing progress

A running scan goes through five phases that nobody can click. Checked `GhostStepper`: it renders each step as a button for navigation ("lets people move between steps"), and `disabled` keeps the buttons. There is no read-only progress variant.

Workaround: the phase list in `apps/web/app/pages/repos/[repo]/scans/[id].vue` is an ordered list with `aria-current="step"` and hidden status text.

Would help: a display-only mode on `GhostStepper` that renders list items instead of buttons.

### Headless progress bar has no fill element

`GhostProgress` from `@ghostvue/vue` gives the progressbar semantics but renders nothing inside the track, so the filled part has to be drawn by the app. The themed one draws it, but this app styles the headless parts with its own tokens.

Workaround: `apps/web/app/pages/repos/[repo]/scans/[id].vue` passes the percentage as a `--p` custom property and draws the fill with `::before`.

Would help: the headless component exposing the percentage as a CSS custom property (or a child element) so a fill can be styled without computing it again.

### No chart components (stacked columns, line, bar)

- **Needed:** the Reporting page shows a stacked column chart, a small line chart and two bar rows, each with hover details and a table view.
- **Checked:** the `ghostvue` MCP component list and the `@ghostvue/vue` and `@ghostvue/themes` exports for chart, graph, sparkline, bar and meter parts. `GhostProgress` is the nearest and draws a single value only.
- **Workaround:** `apps/web/app/components/StackedColumns.vue`, `apps/web/app/components/TrendLine.vue` and the bar rows inside `apps/web/app/components/ReportView.vue`, drawn with plain elements and theme tokens.
- **Would help:** a small set of themed chart primitives (column, stacked column, line) with a built-in hover readout and an accessible table fallback, or documented chart color tokens (series, grid, status) so hand-built charts stay in step with the theme.

### No tooltip that follows a list of marks

- **Needed:** hover and keyboard-focus details for each column of a chart.
- **Checked:** `GhostTooltip` wraps one trigger each; a chart needs one per column, which mounts a tooltip root for every mark. Collision handling at the chart's edges was not tried.
- **Workaround:** a CSS popup inside each column in `apps/web/app/components/StackedColumns.vue`, aligned left, centre or right by position.
- **Would help:** one tooltip that can be shared by a group of triggers and moves between them.

### No diff view

- **Needed:** the fix review page shows each changed file as a diff: added and removed lines marked, a few lines of context, and a marker where lines are skipped.
- **Checked:** the `ghostvue` component list in `@ghostvue/vue` and `@ghostvue/themes` for a diff or compare component (none), and `GhostCodeBlock`, which renders one text and has no per-line state (see the entry on line marks above).
- **Workaround:** `apps/web/app/components/DiffView.vue` (file diffs with context, using the `diff` package) beside the earlier `apps/web/app/components/TextDiff.vue` (two short texts), both drawn with theme tokens.
- **Would help:** a `GhostDiff` that takes a before and an after text, or a per-line slot on `GhostCodeBlock` that would let one be built on it.

### A select cannot be cleared from outside

- **Needed:** the repository switcher shows "Choose a repository" again when the page being shown is not a repository's.
- **Checked:** `GhostSelect` with `model-value` set back to `undefined`: it keeps showing the option it had, so the switcher named a repository while the rest of the page showed none. The typed props take no `null`.
- **Workaround:** a `key` on `GhostSelect` in `apps/web/app/components/AppSelect.vue` that changes when the value becomes empty, so the select is created again.
- **Would help:** `model-value` of `undefined` or `null` meaning "nothing selected" and showing the placeholder.

### GhostSpinner draws nothing with a custom theme

- **Where:** the running rows of the scan history (`apps/web/app/pages/repos/[repo]/scans/index.vue`).
- **What happened:** `GhostSpinner` from `@ghostvue/themes/components` renders an empty `role="status"` element with a hidden label. Without one of the flagship theme stylesheets nothing is visible, and no warning says so. The `--ghost-action-spinner-*` tokens exist only for the spinner inside a button.
- **Checked:** the component's type declarations (one `label` prop) and the theme stylesheets for a standalone spinner rule.
- **Workaround:** a ring and rotation for `.ghost-spinner` in `apps/web/app/theme/astra.css`.
- **Would help:** a minimal default look in `base.css` driven by tokens (size, width, duration), or a documented note that the consumer must draw it.

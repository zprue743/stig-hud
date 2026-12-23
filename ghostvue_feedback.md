# GhostVue feedback

Notes for the GhostVue team from building ASTRA: friction, gaps, and things we built ourselves because GhostVue did not have them. The project owner passes this file on to the GhostVue team. Clear it only when the owner asks.

How to add an entry: newest first, one entry per issue, with the GhostVue version, what we were doing, what got in the way, what we did instead, and what would have helped. If a workaround was built in this repo, give its path so it can be deleted when GhostVue ships the feature.

Last cleared: 2026-12-23.

## Open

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

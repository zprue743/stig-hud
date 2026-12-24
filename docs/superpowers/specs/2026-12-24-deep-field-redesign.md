# Deep field: the ASTRA visual redesign

Decided 2026-12-24. This replaces the palette, type and shell described in section 4 of the design spec. Behavior is unchanged.

## Intent

The first build worked but looked like a plain web form. The interface should feel modern and a little like looking at a night sky, without the blue and periwinkle look common to AI products, and pages should say less.

## Approaches considered

- **Flight deck.** Warm black, amber accent, square panels with corner ticks, a top bar, and the rules drawn as concentric rings. Sharp, but closer to an instrument panel than to open space.
- **Deep field (chosen).** Glass panels over a dark ground with a rust haze and a teal haze, a few stars, a teal accent, a side rail with icons, and the rules drawn as a field of stars.

## The design

- **Tokens.** All literal colors stay in `apps/web/app/theme/astra.css`. `--astra-panel` is glass; `--astra-panel-solid` is for anything that floats (menus, cards, dialogs, the drawer). `--astra-well` is the inset color for inputs and code.
- **Backdrop.** One fixed layer behind the page (`body::before`), so scrolling does not repaint it. Stars show in the dark theme only. It is removed in print.
- **Type.** Unbounded for the wordmark, headings and large numerals; Public Sans for text; IBM Plex Mono for identifiers and code.
- **Shape.** Panels 16px, inputs 10px, buttons and tags are pills. Control heights are unchanged, including 44px on touch screens.
- **Mark.** A letter A on a rounded teal tile with a four-pointed star cut out of it. The paths are in `apps/web/app/utils/mark.ts`; `AstraMark.vue` draws it beside the name in the theme's accent, and `pnpm icons` in `apps/web` makes the browser tab and home screen files from it.
- **Shell.** A side rail that stays in place: wordmark, the repository switcher with its team named above it, navigation with icons, then the person, sign out and an icon theme switch.
- **Rule map.** On the overview each rule is a star. Status is carried by size and form as well as color: open is largest with a halo, not a finding is a disc, not applicable a dash, not reviewed a small ring. The four counts sit in the same panel.
- **Rule page.** The STIG text is behind Discussion, Check and Fix tabs. History is a timeline.
- **Copy.** Explanations are one short sentence or removed. Warnings about security (development sign-in, source code leaving the network, CAT I safeguards) are kept, shortened.

## Constraints kept

Dark and light themes, status never by color alone, category by badge form, the marking banner's policy colors, the responsive and web-vitals budgets, and GhostVue components throughout. `AppIcon.vue` is the one new workaround and is listed in `ghostvue_feedback.md`.

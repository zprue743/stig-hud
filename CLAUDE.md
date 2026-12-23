# ASTRA: instructions for coding agents

ASTRA stands for Application Security Tracking, Remediation and Audit. The repository keeps its original name, `stig-hud`.

Read `docs/superpowers/specs/2026-12-23-stig-hud-design.md` and `docs/superpowers/plans/2026-12-23-stig-hud.md` before changing anything.

## GhostVue

The UI is built with GhostVue (`@ghostvue/nuxt`, `@ghostvue/vue`, `@ghostvue/themes`), which the project owner also maintains.

- Look components up with the `ghostvue` MCP server before writing UI. Do not guess props or slots.
- **Keep `ghostvue_feedback.md` current.** Whenever GhostVue causes friction, lacks a component or option you need, has unclear docs, or makes you build something yourself, add an entry in the same change. Building a workaround is fine when GhostVue does not support something, but it must be noted there with the workaround's path. Do not quietly build your own replacement for something GhostVue should provide.
- Before reaching for a custom component, check that GhostVue really has nothing that fits, and say what you checked in the entry.
- Only clear the file when the project owner asks.
- **Stay on the latest GhostVue release.** At the start of each plan milestone, and whenever a Dependabot pull request for `@ghostvue/*` is open, compare the installed version with `npm view @ghostvue/vue version`. When a newer one exists: read the release notes on the GitHub releases page of the GhostVue repository (the `repository` link on the npm page for `@ghostvue/vue`) for every version in between, upgrade all `@ghostvue/*` packages together (including the `@ghostvue/mcp` pin in `.mcp.json`), run lint, type-check and tests, remove any workaround the release makes unnecessary and its entry in `ghostvue_feedback.md`, and summarize what changed in the commit message. If the release notes cannot be read, say so and ask before upgrading.

## Themes

Dark and light themes are both required. Never hard-code a color in a component; use theme tokens. Every new screen is checked in both modes.

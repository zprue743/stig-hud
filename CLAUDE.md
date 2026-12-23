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

## UDS

The UDS Package in `uds/` is optional and is not the main product. For any UDS work, load the matching skill from the `uds-skills` repository before answering or editing:

- What something is, or which repository or doc owns it: `uds-ecosystem`
- `Package` and `Exemption` resources, gateway exposure, network rules, SSO, policy denials: `uds-package-cr`
- Package layout (`zarf.yaml`, flavors, images, values, `uds run`, tests), packaging a first-party app: `uds-package-authoring`
- Bundles (`bundle.uds.hcl`, signing, deploy): `uds-bundles`
- Versioning, signing and publishing: `uds-package-release`
- Something on a UDS Core cluster is broken and the cause is unknown: `uds-troubleshooting`
- Installing or upgrading UDS Core: `uds-core-deploy`

Do not answer UDS version, flavor or bundle-format questions from memory; they change every few weeks. When UDS work here shows that a skill is missing something or is out of date, and you have verified the correct behavior, open a pull request to the `uds-skills` repository with the fix. That repository allows no CI or GitHub Actions. If the skills are not installed, say so and ask. Do not copy the public UDS package template into this repository, and do not add release automation for the package without the project owner's say.

## Development key

The OpenAI key for development, `eval/` and opt-in integration tests comes from the environment variable `ASTRA_STIG_KEY`. Do not use `OPENAI_API_KEY`, do not print the value, and do not write it to any file. If it is not set where you are running, skip the work that needs it and say so.

## Themes

Dark and light themes are both required. Never hard-code a color in a component; use theme tokens. Every new screen is checked in both modes.

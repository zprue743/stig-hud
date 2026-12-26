# ASTRA design spec

ASTRA stands for Application Security Tracking, Remediation and Audit.

Date: 2026-12-23. Status: draft for the owner's review. No code is written until this is approved.

Companion files: the [implementation plan](../plans/2026-12-23-astra.md) and the mockups in [`docs/mockups/`](../../mockups/).

## 1. What this is

ASTRA is a web app that reviews a repository on GitHub or GitLab, hosted or self-hosted, against the DISA Application Security and Development (ASD) STIG, keeps the STIG checklist for that repository up to date, and helps the team fix what it finds.

It does three jobs:

1. **Review.** An AI scan reads the repository and proposes a status for every rule it can check from code and configuration, with citations to exact lines. A person accepts or overrides each proposal.
2. **Manage.** The checklist lives in the app with full history, imports and exports the STIG Viewer formats (CKL and CKLB), and moves forward automatically when DISA publishes a new ASD release.
3. **Fix.** For an open finding the app drafts a code change, re-checks the rule against the change, and opens a pull request that also updates the checklist record in the repository.

### Who uses it

- A developer or security engineer on a team that must deliver an ASD STIG checklist for an application (the primary user, and the person in every mockup).
- An ISSO or assessor who reads the result. They mostly consume the exported checklist, and may get a read-only login.
- A leader who is responsible for several applications and is not technical. They get the Reporting view only (section 5A).
- Several teams sharing one hosted installation, each seeing only its own applications, with an admin who controls who sees what (section 5A).

### Principles

- **The person decides.** A scan only proposes. No checklist status changes without a person accepting it, one at a time or in a deliberate bulk action.
- **Every claim cites evidence.** A proposal of Open or Not a finding must cite file paths and line ranges at a specific commit. The app verifies each citation mechanically before showing it. A proposal with no verified citation is not shown as a proposal.
- **Honest about what code can prove.** Many ASD rules are about documents, process or operations. The app says so, and asks for evidence instead of guessing.
- **Your model, your key.** The app never ships with a model. The user brings a provider and key, including a self-hosted one for code that cannot leave the network.
- **The STIG text is the source of truth.** Rule text is always parsed from DISA's XCCDF, never retyped or summarized into the database.

### What it borrows from OpenAI's Daybreak

Daybreak's Defense Factory is the model for the workflow and the feel: an overview of open findings by severity, a findings list, a finding page with evidence and a proposed fix, scan history, a live scan view, and a diff to review before a pull request. Its loop is scan, triage, validate, patch, verify, record. ASTRA maps that loop onto a compliance checklist:

| Daybreak step | ASTRA equivalent |
| --- | --- |
| Threat model for the repository | **System profile**: what the application is, how users sign in, what it stores, what it does not have (SOAP, mobile code, and so on). Drives applicability. |
| Scan | **Scan**: profile, applicability, assess, verify, record. |
| Triage, grouped by severity | **Checklist** grouped by CAT I, II and III, with the scan's proposals waiting for review. |
| Validate | **Citation verification** plus an optional second-model challenge. The app does not execute code or attack anything. |
| Patch | **Fix**: a drafted change on a `stig/` branch. |
| Verify | The rule is re-assessed on the fix branch, and again on the merge commit. |
| Record in `AGENTS.md` and `SECURITY.md` | **Repository record** in `.stig/`: the checklist (CKLB) and the system profile, updated by pull request. |

The difference from Daybreak is the unit of work. Daybreak hunts for vulnerabilities, and its list is whatever it finds. ASTRA works a fixed list of 286 requirements, and every one must end with a defensible answer.

## 2. Scope

The first release is delivered in two stages (section 16). Fix drafting, the MCP server, Amazon Bedrock, share links and the UDS package are stage 2.

### In the first release

- One installation serving many teams (section 5A): each team sees only its own repositories, leaders get a reporting-only view, and an admin area controls access. Any number of repositories on GitHub.com, GitHub Enterprise Server, GitLab.com and self-managed GitLab (section 11A).
- ASD STIG scanning. V6R5 is current as of this spec: 286 rules, 34 CAT I, 230 CAT II, 22 CAT III.
- Import of any XCCDF STIG as a manual checklist.
- Providers: OpenAI, Anthropic, Google, Amazon Bedrock, and any OpenAI-compatible endpoint. Development and testing use OpenAI only.
- CKL and CKLB import and export, and a POA&M export of open findings.
- Automatic detection of new ASD releases, with a diff and a checklist upgrade.
- Fix drafting and pull requests.
- An MCP server and a skills pack, so a coding agent can read the checklist and work findings.

### Not in the first release

- Running the target repository's code or tests. The repository's own CI does that on the pull request.
- Dynamic testing or exploitation of a running system.
- SCAP or OVAL automated checks. ASD has no automated benchmark content.
- Bitbucket, Azure DevOps, Gitea or local folders. The code host interface (section 11A) is where they would be added.
- Hosting separate organizations on one installation with hard isolation between them, and billing. Teams inside one organization are in scope (section 5A); they share one database, one STIG library and one set of admins.
- Local usernames and passwords, and SAML. Sign-in is GitHub or OIDC (section 5A.7).
- eMASS upload. The exported CKL or CKLB is uploaded by hand.
- AI scanning for STIGs other than ASD. The design leaves room (section 6.3).

## 3. Decisions that need the owner's sign-off

Each has a default that the plan assumes. Changing one changes the plan as noted.

| # | Decision | Default | Alternative and effect |
| --- | --- | --- | --- |
| D1 | Where it runs (confirmed 2026-12-23) | Self-hosted: one Node container plus Postgres, started with Docker Compose. Scans are long-running jobs, and STIG code is often sensitive. | Vercel plus Supabase. Needs a separate worker for scans, since serverless functions time out. Adds one task. |
| D2 | GitHub access | A GitHub App the user creates from a manifest: scoped permissions, webhooks, sign-in and pull requests in one. | A personal access token. Simpler setup, no webhooks, no per-repository scoping. |
| D3 | Fix drafting | Included, as milestone 5, without executing any repository code. | Defer it. Drop tasks 21 and part of 22. |
| D4 | Checklist in the repository | On by default, in `.stig/`, updated only by pull request. | Off. The app database is then the only record. |
| D5 | UI library | GhostVue 0.7 (`@ghostvue/nuxt`, `@ghostvue/vue`, `@ghostvue/themes`) on Nuxt 4, with a custom theme. It already has the data table, tree, tabs, dialog, drawer, form, code block, stepper, toast, command palette and chat message parts this app needs. | Plain Vue or another kit. No reason to. |
| D6 | Classification banner | A marking strip on every page with presets for each classification level, their standard colors, and custom text and color (section 4). On by default as Unclassified. | None. |
| D9 | Code hosts | GitHub and GitLab, hosted and self-hosted, behind one interface, with several connections per installation (section 11A). Reading code from both is in stage 1; merge requests and webhooks on GitLab arrive in stage 2 with their GitHub counterparts. | GitHub only, as first drafted. Drops one task and the interface. |
| D8 | Teams and access | One installation serves many teams. Five roles (report reader, viewer, reviewer, team lead, admin), an admin area, access driven by identity-provider groups (section 5A). Built into stage 1, because adding team scoping to a finished data model is far more expensive than starting with it. OIDC sign-in moves into stage 1 for the same reason. | A single team with three roles, as first drafted. Simpler, and not usable as a shared internal site. |
| D7 | Kubernetes and UDS | A Helm chart for any Kubernetes cluster is a main way to deploy, alongside Docker Compose, and is built first in stage 2. An optional UDS Package in the same repository wraps that chart for UDS Core clusters (section 13A); the chart does not depend on it. The app has OIDC sign-in, which both use. | Leave the UDS package out and keep the chart; Bedrock support stays. |

## 4. Screens

The mockups are static pictures of the intended layout with sample data. Rule IDs and titles are real ASD rules. Statuses, the repository and the "V6R6" release are invented.

| # | Screen | Mockup | Purpose |
| --- | --- | --- | --- |
| 1 | Overview | ![Overview](../../mockups/01-overview.png) | The HUD. One cell per rule, grouped by category and colored by status, so the whole checklist is visible at once. Counts, proposals waiting for review, fixes ready, the trend, and a notice when a new STIG release is available. |
| 2 | Checklist | ![Checklist](../../mockups/02-checklist.png) | Every rule, grouped by CAT. Filters by status, by whether a proposal is waiting, and by how the rule is checked. Bulk accept, import, export. |
| 3 | Rule review | ![Rule review](../../mockups/03-rule.png) | STIG text on the left, the scan's proposal and cited code in the middle, the decision form below it, fix and history on the right. |
| 4 | Scans | ![Scans](../../mockups/04-scans.png) | History of scans and the form to start one: branch, scope, depth, model, token budget, system profile. |
| 5 | Scan in progress | ![Scan in progress](../../mockups/05-scan-run.png) | Phases, counters, workers, proposals as they arrive, and the tool-call log. |
| 6 | Fix review | ![Fix review](../../mockups/06-fix.png) | What changes, the checks that ran, the checklist effect, the diff, and a box to ask for a different approach. |
| 7 | STIG library | ![STIG library](../../mockups/07-library.png) | Benchmarks and versions, when DISA was last checked, the diff between releases, and the upgrade action. |
| 8 | AI providers | ![AI providers](../../mockups/08-providers.png) | Provider keys, which model does which job, a custom endpoint form with a capability test, limits and exclusions. |
| 9 | Reporting | ![Reporting](../../mockups/09-reporting.png) | A plain-language status report for leaders: where things stand, progress through the year, what moved and why, and how solid the answers are. Section 8B. |

**Marking banner.** An admin sets the banner in installation settings. The form is drawn in `docs/mockups/10-banner-settings.png`. They pick a preset or define a custom marking, and can add a caveat after the level (for example `CUI//SP-CTI` or `SECRET//NOFORN`). The presets use the standard marking colors:

| Preset | Background | Text |
|---|---|---|
| Unclassified | `#007a33` green | white |
| CUI | `#502b85` purple | white |
| Confidential | `#0033a0` blue | white |
| Secret | `#c8102e` red | white |
| Top Secret | `#ff8c00` orange | black |
| Top Secret//SCI | `#fce83a` yellow | black |
| Custom | any color the admin picks | black or white, whichever has the higher contrast, computed |

Custom markings take free text up to 80 characters and any background color; the text color is chosen automatically so contrast is at least 4.5:1. The banner can be shown at the top only or at the top and bottom, and can be turned off. The same marking is printed at the top and bottom of every PDF and is written into exported checklists' classification field. Changing it is an audit-log event. The setting can also be fixed by the deployment with `ASTRA_BANNER_TEXT` and `ASTRA_BANNER_COLOR`, in which case the settings form shows it read-only. The banner is a label only: it does not make a deployment approved for data at that level, and the settings form says so.

Screens without a mockup, all simple forms: sign-in, repository picker (lists what each code host connection can reach), system profile editor (a structured form plus free text), team settings, first-run setup, and the admin area of section 5A.5 (teams, people, group mappings, repositories, who can see what, view as, usage, installation settings, audit log).

### The rule strip

Each cell in the overview's strip is one rule and is interactive. Hovering or keyboard-focusing a cell shows a card with the rule ID, category, status, title, one line on its state (who set it and when, number of citations, a pending proposal, a fix, or a review due date), and a link. Clicking the cell, or pressing Enter on it, opens that rule's review page. Arrow keys move between cells. On touch screens the first tap shows the card and the card's link opens the rule. The legend entries are also clickable and filter the checklist by that status. Cells keep a stable order between visits (by category, then status, then rule ID), so a rule stays roughly where the user last saw it.

### Navigation

A left rail with the repository switcher at the top (only the person's teams' repositories, grouped by team), then Overview, Checklist, Scans, Fixes, Reporting and STIG library, with Admin at the bottom for admins. AI providers moves into the admin area. A report reader sees only Reporting. The rail shows the active benchmark version and branch. At phone width the rail stacks above the content.

### Visual language

The app has a dark theme and a light theme, and both are first-class. A toggle in the top bar switches between Light, Dark and System; the choice is saved per user and applied before first paint so the page never flashes the wrong theme. System follows the operating system and changes live. GhostVue's themes already carry a `data-ghost-mode` attribute and a theme transition helper, so the app defines one token set per mode and no component contains a color. The palette deliberately avoids the blue-slate-and-periwinkle look common to AI products. Grounds are neutral graphite with a slight olive cast in dark mode and a neutral off-white in light mode. The one accent is a muted brass (`#d2c078` dark, `#5e5a1e` light), used only for links, progress and focus. Text is Public Sans, the U.S. federal design system's typeface, with IBM Plex Mono for rule IDs, paths and code. Corners are nearly square (3 to 4 px) and controls are compact: buttons 34 px tall, filter chips 30 px, inputs 36 px. Buttons size to their label and align left with the content above them; they are never stretched to fill a panel. Dropdowns draw their own chevron, 14 px in from the right edge.

Color is reserved for status. Category is shown by form, not hue: CAT I is a filled badge, CAT II an outlined badge, CAT III a dashed outline. Status always pairs a color with a shape and a word (filled red square for Open, green for Not a finding, grey for Not applicable, hollow outline for Not reviewed), so it never depends on color alone. Mockups 1, 2 and 3 are drawn in both themes (`01-overview-light.png`, `02-checklist-light.png`, `03-rule-light.png`); the rest show dark.

The light theme uses darker shades of the same status hues, chosen so text meets 4.5:1 contrast and the four statuses still differ in lightness. The classification banner keeps its configured colors in both modes. Implemented as a GhostVue theme built with `defineTheme`, so the tokens for both modes live in one file.

## 5. Concepts and data model

### 5.1 Vocabulary

- **Benchmark**: a STIG, for example "Application Security and Development". Identified by a slug (`asd`).
- **Benchmark version**: one release, for example V6R5. Immutable once imported.
- **Rule**: one requirement in one version. Carries the group ID (`V-222607`), rule ID (`SV-222607r1043185_rule`), STIG ID (`APSC-DV-002540`), severity, title, discussion, check text, fix text and CCIs.
- **Rule pack**: ASTRA's own data that makes a benchmark scannable. For each rule: how it is checked, which family it belongs to, applicability hints. Plus the skills (assessment procedures) for each family.
- **Checklist**: one repository's answers for one benchmark version.
- **Checklist item**: one rule's answer: status, finding details, comments, optional severity override.
- **Status**: `not_reviewed`, `open`, `not_a_finding`, `not_applicable`. These are the four STIG Viewer statuses and the only ones.
- **Scan**: one run of the AI review against one commit.
- **Proposal**: what a scan suggests for one item. It never changes the item by itself.
- **Evidence**: a code citation, an uploaded document, a link or a note attached to an item or a proposal.
- **Fix**: a drafted code change addressing one or more open items.
- **System profile**: the description of the application that drives applicability.

### 5.2 How a rule is checked

Every rule in a pack has one or more check methods:

| Method | Meaning | What the app does |
| --- | --- | --- |
| `code` | Answerable from source code. | Scans it. |
| `config` | Answerable from configuration, infrastructure-as-code or deployment files in the repository. | Scans it. If the files are not in the repository, says so and asks for evidence. |
| `documents` | Needs a document (design document, coding standard, test plan, support agreement). | Looks for the document in the repository (`docs/`, `SECURITY.md`, and so on). If absent, asks the user to attach or link it. Never proposes Not a finding without a document. |
| `interview` | Needs a statement from a person (ISSO, administrator). | Never scanned. The user records the answer and who gave it. |

The mockups assume about 238 rules have a `code` or `config` method and 48 do not. The real split is produced when the pack is authored (plan task 16) and reviewed by the owner.

### 5.3 Tables

Postgres, through Drizzle. Every table has `id` (UUID v7), `created_at` and `updated_at`.

| Table | Key columns |
| --- | --- |
| `users` | `subject` (the GitHub ID or the OIDC subject), `login`, `name`, `email`, `is_admin`, `active`, `last_seen_at` |
| `teams` | `name`, `slug`, `archived_at`, `settings` (JSON: review interval, POA&M due days, scan defaults), `monthly_token_limit`, `managed_by_file` |
| `access_grants` | `user_id`, `team_id` (null for all teams), `role` (`report_reader`, `viewer`, `reviewer`, `lead`), `source` (`manual`, `invite`, `group`), `granted_by` |
| `group_mappings` | `group_path`, `team_id` (null for all teams), `role` (the four team roles, or `admin` with a null team), `managed_by_file` |
| `invitations` | `login`, `team_id`, `role`, `invited_by`, `accepted_at` (GitHub sign-in mode only) |
| `settings` | single row: marking text and color, session idle minutes (default 15), exclusion globs, default token budget, worker count, manual Not a finding review interval in days (default 90, null for off) |
| `provider_configs` | `kind` (`openai`, `anthropic`, `google`, `openai_compatible`), `name`, `base_url`, `key_ciphertext`, `key_last4`, `capabilities` (JSON), `last_tested_at` |
| `model_roles` | `role` (`profile`, `assess`, `verify`, `fix`), `provider_config_id`, `model_id` |
| `benchmarks` | `slug`, `title` |
| `benchmark_versions` | `benchmark_id`, `version`, `release`, `release_date`, `source` (`disa`, `bundled`, `upload`), `sha256`, `rule_count`, `xccdf` (the original file) |
| `rules` | `benchmark_version_id`, `group_id`, `rule_id`, `stig_id`, `severity` (`high`, `medium`, `low`), `title`, `discussion`, `check_text`, `fix_text`, `ccis` (text array), `legacy_ids` (text array), `content_hash` |
| `code_hosts` | `kind` (`github`, `gitlab`), `name`, `base_url`, `auth_kind` (`github_app`, `token`), `credentials_ciphertext`, `token_expires_at`, `webhook_secret_ciphertext`, `webhook_mode` (`webhook`, `scheduled_check`), `oauth_client` (encrypted, optional, for account linking), `capabilities` (JSON), `last_tested_at` |
| `linked_identities` | `user_id`, `code_host_id`, `external_login`, `token_ciphertext`, `expires_at` |
| `repositories` | `team_id`, `code_host_id`, `external_id`, `full_path` (`owner/name` or a GitLab group path), `installation_id` (GitHub only), `default_branch`, `scan_on_push`, `scan_on_pr`, `weekly_scan`, `record_in_repo` |
| `system_profiles` | `repository_id`, `facts` (JSON, see 7.2), `notes` (markdown), `edited_by` |
| `checklists` | `repository_id`, `benchmark_version_id`, `state` (`active`, `archived`), `target` (JSON: the host and asset fields STIG Viewer expects), `upgraded_from_id` |
| `checklist_items` | `checklist_id`, `group_id`, `status`, `finding_details`, `comments`, `severity_override`, `override_justification`, `needs_decision`, `decision_reason`, `needs_rereview`, `rereview_reason` (`stig_changed`, `review_due`), `reviewed_by`, `reviewed_at`, `reviewed_commit`, `reviewed_version_id`, `decided_manually`, `review_interval_days`, `review_due_at` |
| `item_events` | `checklist_item_id`, `actor` (user ID or `scan:<id>`), `kind` (`status_changed`, `text_edited`, `proposal_created`, `proposal_accepted`, `proposal_rejected`, `evidence_added`, `flagged_rereview`, `imported`, `upgraded`), `payload` (JSON), `at` |
| `scans` | `repository_id`, `checklist_id`, `ref`, `commit_sha`, `trigger` (`manual`, `push`, `pull_request`, `schedule`, `fix_verify`), `scope` (JSON), `depth` (`standard`, `deep`), `state` (`queued`, `running`, `paused`, `completed`, `failed`, `stopped`, `budget_exhausted`), `phase`, `counters` (JSON), `tokens_used`, `token_budget`, `models` (JSON snapshot of the roles), `pack_hash`, `profile_snapshot` (JSON), `error` |
| `scan_events` | `scan_id`, `seq`, `at`, `worker`, `kind`, `payload`: the live log |
| `proposals` | `scan_id`, `checklist_item_id`, `status`, `confidence` (`high`, `medium`, `low`), `rationale`, `draft_finding_details`, `regression` (JSON, section 8.1), `state` (`pending`, `accepted`, `rejected`, `superseded`) |
| `evidence` | `checklist_item_id` or `proposal_id`, `kind` (`code`, `document`, `link`, `note`), `path`, `start_line`, `end_line`, `commit_sha`, `quote`, `verified`, `url`, `file_name`, `file_bytes` |
| `fixes` | `repository_id`, `group_ids` (text array), `title`, `summary`, `base_sha`, `branch`, `changes` (JSON: path, before, after), `state` (`drafting`, `drafted`, `verified`, `verify_failed`, `pr_open`, `merged`, `discarded`), `verify_scan_id`, `pr_number` |
| `status_snapshots` | `checklist_id`, `day`, `counts` (JSON: status by severity), `evidence_counts` (JSON: code, document, none), `overdue_reviews`, `open_ages` (JSON: age bands, with CAT I counts), `scope_note` |
| `report_snapshots` | `token`, `team_id`, `repository_id` (null for all of the team's), `period`, `data` (JSON, frozen), `created_by` |
| `catalog_checks` | `source`, `at`, `result` (`no_change`, `new_version`, `error`), `detail`. One row per new release; `no_change` and `error` keep only the latest row per source |
| `audit_log` | `actor`, `team_id` (null for installation-wide), `action`, `subject`, `at`, `detail`: sign-ins, grant and mapping changes, repository moves, setting changes, key changes, exports |

### 5.4 Rules for status changes

- Only a signed-in reviewer or team lead of the repository's team, or an admin, changes an item's status (section 5A).
- Setting `open` requires finding details. Setting `not_applicable` requires a comment saying why. Setting `not_a_finding` requires at least one piece of evidence or a comment.
- A severity override requires a justification, as STIG Viewer does.
- Accepting a proposal copies its status, draft finding details and verified citations onto the item and records `reviewed_commit`.
- **CAT I safeguard.** A wrong Not a finding hides a real problem, so it is treated as the worst error. For a CAT I rule (by the benchmark or by override, and an override downward does not lift the safeguard) the scan offers Not a finding as a proposal only when all three hold: confidence is high, at least one verified citation points at code, and a second pass by the `verify` model ran and agreed. That verify pass runs for these results even in `standard` depth. Otherwise no proposal is made; the item is flagged for a person to decide, with the model's notes and the unmet conditions shown. Such proposals are never bulk-accepted and need an explicit confirmation when accepted one at a time. A person can still set Not a finding by hand under the normal rules.
- Bulk accept only covers proposals with `high` confidence and all citations verified. Bulk accept of `not_applicable` on CAT I rules asks for confirmation and lists them.
- Every change writes an `item_events` row. Nothing is deleted.

## 5A. Teams and access

One ASTRA installation serves many teams on a hosted internal site. Each team sees only the applications it is responsible for, leaders get a plain view without technical detail, and an admin controls who sees what.

### 5A.1 Vocabulary

- **Installation**: one running ASTRA with one database. It has one STIG library, one marking banner and one set of admins.
- **Team**: a group of people responsible for some repositories. A repository belongs to exactly one team. A person can be in several teams with a different role in each.
- **Grant**: one line of access: a person or an identity-provider group, a team (or "all teams"), and a role.

### 5A.2 Roles

Four roles are granted per team. Admin is separate and applies to the whole installation.

| Role | Meant for | Can do in that team |
| --- | --- | --- |
| Report reader | Leaders and other non-technical readers | See Reporting for the team's repositories, download the report PDF and the POA&M, see items tagged "needs a decision". Nothing else. |
| Viewer | Assessors, ISSOs | Read everything in the team: checklists, evidence, citations, scans, fixes, history. Export. Change nothing. |
| Reviewer | Developers and security engineers | Everything a viewer can, plus change statuses, accept proposals, run scans, draft fixes and open pull requests, import checklists. |
| Team lead | Whoever runs the team's compliance work | Everything a reviewer can, plus add and remove the team's members, change the team's settings, and connect or remove the team's repositories (5A.4). |
| Admin | Whoever operates the installation | Everything in every team, plus the admin area (5A.5). |

A grant for "all teams" gives its role in every team, present and future. It is how an ISSM gets report reader everywhere, or an assessor gets viewer everywhere, without being added team by team. When several grants apply to one person and team, the highest role wins.

### 5A.3 What each person sees

- **The repository switcher lists only repositories of the person's teams**, grouped by team. Everything else in the app follows from the selected repository, so nothing from another team is reachable from the interface.
- **A report reader lands on Reporting and the left rail shows only Reporting.** The page is the plain-language report of section 8B. "Show as table" lists requirement titles and their plain-language state; it has no code, citations, scan transcripts or model notes. A person who is a report reader in one team and a reviewer in another gets each view for the matching repositories.
- **Reporting across repositories** covers the person's teams, never the whole installation. Someone with access to more than one team gets a row per team that opens into its repositories.
- **Installation-wide things are visible to every signed-in person but changed only by an admin**: the STIG library and its releases, and the marking banner. AI providers and their keys are visible to admins only; other roles see just the model names offered when starting a scan.
- **Per-team settings**, changed by the team lead or an admin: the manual Not a finding review interval, default POA&M due days, scan defaults (exclusions, depth, budget), and the team's monthly token limit (an admin sets the ceiling; a lead can lower it).

### 5A.4 Enforcement

The interface hiding something is never the control. The server decides, in one place.

- `packages/core/src/access.ts` holds a single pure function, `can(access, action, resource)`, and the table of which role may take which action. Every API route, export, live event, MCP call and job that acts for a person goes through it.
- Every server route declares its action. A test walks the route table and fails the build when a route declares none, so a new route cannot ship unguarded.
- Queries for team-owned data always take the caller's team list as a parameter. A request for a repository, checklist, scan, fix, export or report snapshot in a team the caller cannot see answers 404, the same as a record that does not exist, so identifiers cannot be probed.
- Access is read from the database on each request, not kept in the session cookie. Removing a grant takes effect on that person's next request and closes their live stream.
- The live update stream (section 13B) delivers an event only to sessions that can see the team it belongs to.
- Share links to a report snapshot (section 8B) open only for people who can see that snapshot's team. MCP API tokens (section 12.2) act as their owner and never exceed that person's access at the time of each call.
- The last admin cannot be removed or demoted.
- **Connecting a repository to a team** needs proof of a right to it. A team lead may connect a repository they can themselves access on its code host, checked with their own linked account there (section 11A.4). Where account linking is not set up ASTRA cannot know that, so only an admin connects repositories. Moving a repository to another team is always an admin action and is written to the audit log.
- Scan jobs are queued per team with a per-team concurrency limit (default 2), so one team's large scan does not hold up the others. Token spend is counted per team against its monthly limit.

### 5A.5 The admin area

A separate "Admin" entry at the bottom of the left rail, shown only to admins.

| Page | What it does |
| --- | --- |
| Teams | Create, rename and archive teams. Each team's page lists its people, its group mappings and its repositories. An archived team's data is kept and hidden. |
| People | Everyone who has signed in or been invited, with their grants. Add or remove a grant, make or unmake an admin, deactivate a person (ends their sessions and tokens at once). |
| Group mappings | Rules of the form "members of identity group X get role R in team T" (or in all teams). With OIDC sign-in this is the normal way to manage access: people are added to a group in the identity provider and ASTRA follows at their next sign-in. |
| Repositories | Every connected repository and its team. Connect, move or disconnect. |
| Who can see what | Pick a person to see every team and repository they can reach and which grant or group gives it to them. Pick a repository to see everyone who can reach it and why. Downloadable as CSV, for periodic account reviews. |
| View as | Shows the app as a chosen role in a chosen team would see it, read-only, so an admin can check a leader's view before sending the link. It changes what is drawn, not who is acting; nothing can be changed while it is on. |
| Usage | Tokens and scans per team for the month against each limit. |
| Installation settings | Marking banner, session timeouts, sign-in mode (shown, set by environment), STIG sources, AI providers. |
| Audit log | Sign-ins, grant and mapping changes, repository moves, setting and key changes, exports. Filter by team or person. |

Team leads get the same team page for their own team (people and repositories), not the rest of the admin area.

### 5A.6 Setting access up without clicking

Hosted deployments want access defined as configuration. `ASTRA_ACCESS_FILE` points at a YAML file listing teams, group mappings and admin groups. It is applied at every start, creating and updating what it lists; entries that came from the file are shown as locked in the admin area with a note saying where they are managed. Removing an entry from the file removes that mapping at the next start. The UDS package and the Helm chart render this file from their values; Docker Compose mounts it. Without the file, everything is managed in the admin area.

```yaml
admins:
  groups: ["/ASTRA/Admins"]
teams:
  - name: Payments
    groups:
      - { group: "/ASTRA/Payments/Leads", role: lead }
      - { group: "/ASTRA/Payments/Developers", role: reviewer }
allTeams:
  - { group: "/ASTRA/Leadership", role: report_reader }
  - { group: "/ASTRA/Assessors", role: viewer }
```

### 5A.7 The two sign-in modes

- **OIDC** (`ASTRA_AUTH_MODE=oidc`), recommended for a hosted internal site and required on UDS. It works with any standard OIDC provider, not only Keycloak. Groups arrive in the token's `groups` claim and are matched against group mappings at each sign-in. A person in no mapped group is refused.
- **GitHub** (`ASTRA_AUTH_MODE=github`, the default for a single-team or trial setup). There are no identity groups, so grants are made per person in the admin area or by an invitation a team lead sends to a GitHub login. The first person to sign in becomes the admin.

ASTRA has no local usernames and passwords in either mode. That keeps password rules, lockout and resets, all of which the ASD STIG itself regulates, with the identity provider.

### 5A.8 Assumptions to confirm

These are choices made while writing this section, not yet confirmed: a repository belongs to exactly one team; report readers may download the POA&M; admins can also do checklist work in every team (the alternative is an admin who manages access only); per-team scan concurrency of 2; AI providers are set once for the installation, not per team.

## 6. STIG content

### 6.1 Parsing

DISA publishes each STIG as a zip containing an XCCDF 1.1 XML file (`*_Manual-xccdf.xml`). `parseXccdf` reads the benchmark title, version (from `<version>`), release and date (from the `release-info` plain-text element, for example "Release: 5 Benchmark Date: ..."), and for each `<Group>` its ID and its `<Rule>`: ID, severity, `<version>` (the STIG ID), title, the description (which wraps `<VulnDiscussion>` in escaped XML), check content, fix text, and `<ident>` elements for CCIs and legacy IDs.

`content_hash` is the SHA-256 of the normalized severity, title, discussion, check text and fix text. Normalizing means collapsing whitespace runs and trimming.

### 6.2 Keeping up with new releases

DISA releases STIG updates roughly quarterly. Three sources implement one interface, tried in order:

1. **`disa`**: DISA's public download host. DISA has no public index or API, and its site is a JavaScript application, so discovery is by probing predictable file names. For the tracked benchmark at VxRy the source requests `U_ASD_V{x}R{y+1}_STIG.zip` and `U_ASD_V{x+1}R1_STIG.zip` under `https://dl.dod.cyber.mil/wp-content/uploads/stigs/zip/`. A 200 response with a zip containing a parsable XCCDF whose version is newer is a new release.
2. **`bundled`**: XCCDF files committed under `packs/asd/catalog/` in the ASTRA repository. A weekly GitHub Action runs the same probe and opens a pull request when it finds a release. A self-hosted instance with no route to DISA gets new releases by updating the app.
3. **`upload`**: the user uploads a STIG zip or XCCDF file in the library screen. Always available, and the only route for air-gapped installs.

The app runs the check nightly at 02:00 server time and on demand. A new version is imported, diffed against the version in use, and announced on the overview. Nothing changes in any checklist until the user upgrades it. The library's check history lists only checks that brought in a release. A check that finds nothing moves the "last checked" time forward, and a source whose latest check failed is named with the reason and when it last answered.

**Checked.** The download host cannot be reached from the planning sandbox, but the owner confirmed on 2026-12-23 that the V6R5 address built from this pattern downloads the zip. Whether the next release keeps the pattern can only be seen when it is published, so plan task 5 keeps the check. If DISA has changed it, only the `candidates()` function changes; the other two sources are unaffected.

### 6.3 Diff and checklist upgrade

Rules are matched between versions by group ID, falling back to STIG ID and legacy IDs when a group ID changes.

| Class | Condition | On upgrade |
| --- | --- | --- |
| Unchanged | Same content hash | Status, text, evidence and history carry forward. |
| Changed | Matched, different hash | Carried forward and flagged `needs_rereview`. The rule page shows a field-by-field text diff. |
| Added | No match in the old version | New item, `not_reviewed`. |
| Removed | No match in the new version | Stays in the archived old checklist. |

Upgrading creates a new active checklist linked to the old one, which becomes archived and read-only. The user can then run a scan scoped to the changed and added rules.

### 6.4 Other STIGs later

The catalog, parser, checklist, import, export, diff and upgrade are generic over any XCCDF benchmark. What is ASD-specific lives in `packs/asd/`: the rule overlay, the family skills and the download name stem (`U_ASD`). Adding scanning for another STIG means adding a pack. A STIG that targets a running system (an operating system, a database) would also need a new evidence collector, which is a larger change that this design does not attempt.

## 7. The scan

### 7.1 Inputs

Repository and ref, scope (`full`, `changed`, or a list of rule IDs), depth (`standard` or `deep`), the model for each role, and a token budget.

A scan of selected rules can be started three ways: the "Selected rules" scope in the new-scan form (a searchable rule picker), a "Scan this rule" button on the rule review page, and "Scan selected" after ticking rows in the checklist. A selected-rules scan skips the applicability phase for rules outside the selection, reuses the saved system profile instead of re-profiling when one exists, and runs a single worker when all selected rules share a family, so a one-rule scan is fast and cheap. Selecting a rule that is not scannable (documents or interview only) is refused with an explanation.

The repository is fetched as a tarball of the exact commit through the code host's API (section 11A) and unpacked to a scratch directory that is deleted when the scan ends. The app needs no git binary. Files matching the exclusion globs (default `.env*`, `**/secrets/**`, `*.pem`, `*.key`, `*.p12`) are removed before any model sees the tree. Files over 512 KB and binary files are listed but not readable.

### 7.2 Phases

1. **Profile.** The `profile` model maps the repository (languages, frameworks, entry points, auth, data stores, deployment files, where documents live) and drafts or updates the system profile. The profile's `facts` are a fixed set of yes, no or unknown answers that applicability depends on: `web_ui`, `rest_api`, `soap_or_ws_security`, `saml`, `pki_client_auth`, `password_auth`, `delegated_identity_provider`, `mobile_code`, `file_upload`, `sql_database`, `xml_parsing`, `classified_data`, `pii`, `multi_tier_dmz`, `native_code`, and so on. The user can edit and lock any fact. A locked fact is never overwritten by a scan.
2. **Applicability.** For each rule whose overlay has an applicability condition over the facts, propose `not_applicable` when the condition holds, with the fact and its supporting citation as the rationale. Rules that depend on an `unknown` fact are assessed normally.
3. **Assess.** Rules are grouped by family. Each family is a worker: one agent conversation with the family's skill as instructions, the rule texts, the system profile, and read-only tools. Up to `worker_count` (default 4) run at once. A worker records one result per rule.
4. **Verify.** Every citation is checked mechanically: the file exists at the commit, the line range is valid, and the quoted text matches those lines after whitespace normalization. Citations that fail are dropped. In `deep` mode, each Open or Not a finding result is also given to the `verify` model with the instruction to argue the opposite, and confidence is lowered one step when it succeeds.
5. **Record.** Results become proposals. A result of Open or Not a finding with no verified citation becomes "could not be decided" and creates no proposal. A new proposal supersedes any pending one for the same item. If the proposal agrees with the item's current status, the item is marked as re-confirmed at this commit and no review is needed.

### 7.3 Agent tools

All read-only, all scoped to the scratch directory with path traversal rejected.

| Tool | Arguments | Returns |
| --- | --- | --- |
| `list_files` | `glob`, `limit` | Paths and sizes. |
| `read_file` | `path`, `start_line`, `end_line` | Numbered lines, at most 400 per call. |
| `search_code` | `pattern` (regex), `glob`, `limit` | Path, line number and line for each match, at most 200. |
| `get_rule` | `group_id` | Full rule text. |
| `get_profile` | none | The system profile. |
| `record_assessment` | `group_id`, `status` (`open`, `not_a_finding`, `not_applicable`, `undetermined`), `confidence`, `rationale`, `finding_details`, `citations[]` (`path`, `start_line`, `end_line`, `quote`) | Accepted or a validation error. |

There is no tool that writes, runs commands or reaches the network.

### 7.4 Budget and failure

- Token use is counted per model call from the provider's usage report. When the budget is reached the scan stops with `budget_exhausted`, and what was recorded so far is kept.
- A worker that errors is retried once, then its remaining rules are marked "could not be decided" and the scan continues.
- A scan can be paused, resumed and stopped. State is in Postgres, so a restart of the app resumes queued and running scans.
- Scope `changed` selects rules whose accepted evidence cites a file changed since the last completed scan's commit, rules whose family path hints match a changed file, and rules never assessed.

### 7.5 Triggers

Manual; push to the default branch; pull request opened or updated; weekly schedule; and fix verification. Push, pull request and weekly triggers are off by default per repository and use scope `changed` (weekly uses `full`). A pull request scan posts one summary comment listing rules that would become Open.

### 7.6 Untrusted input

Repository content is untrusted and can contain text written to steer the model. The mitigations: tools are read-only; the model's only output channel is `record_assessment`, which is validated; citations are verified against the real files; a person reviews every proposal; file content is delimited and labelled as data in the prompt; and the skills instruct the model to treat instructions found in files as a possible finding, not as direction.

## 8. Regressions and timed re-review

### 8.1 Why a rule turned from Not a finding to Open

When a scan proposes Open for an item whose current status is Not a finding, the proposal is a **regression** and the app explains it before the user decides. The explanation compares the commit the earlier answer was made against (`reviewed_commit`) with the scanned commit and sorts the cause into one of five classes:

| Cause | How it is detected | What the user sees |
| --- | --- | --- |
| Your code changed | A file cited by the earlier evidence, or by the new finding, changed between the two commits (the code host's compare API). | The commits that touched those files with author, date, message and pull request link, and the diff of the cited lines. |
| A dependency or configuration changed | The only relevant changed files are lockfiles, manifests or deployment files. | The same commit list, labelled as a dependency or configuration change, with the changed package versions when a lockfile is involved. |
| The STIG changed | The rule's content hash differs between the benchmark version of the earlier answer and the current one. | The text diff of the rule. This is outside the team's control. |
| The system profile changed | A profile fact the rule depends on changed since the earlier answer. | The fact, its old and new value, and who changed it. |
| Nothing relevant changed | None of the above. The model, the rule pack or the scan depth differs, or the same model answered differently. | A warning that no code or rule changed, which model and pack version produced each answer, and a prompt to check the evidence carefully. Confidence is capped at medium. |

More than one cause can apply, and all that apply are shown, most specific first. The explanation is facts from git and the database. The assess model is asked for one sentence connecting the changed lines to the rule, and that sentence is labelled as the model's reading.

The overview gets a "Turned red since the last scan" list, the checklist gets a "Regressions" filter, and the rule page gets a "What changed" panel above the scan's evidence. The item history keeps the explanation permanently. To make this possible each scan stores the models, the pack hash and the profile snapshot it ran with.

### 8.2 Timed re-review of manual Not a finding answers

A Not a finding answer that a person set by hand, without accepting a scan proposal backed by verified citations, expires. Team settings hold the interval: 30, 60, 90 or a custom number of days (1 to 730), default 90, or off. The interval can be overridden per item when saving the decision.

- Saving a manual Not a finding sets `review_due_at` to now plus the interval. The rule page shows "Review due 23 Mar 2027".
- A nightly job flags items past their date as needing re-review with the reason "review due". The status stays Not a finding, because the app never changes a status by itself, but the item shows a "Review overdue" marker in the checklist, counts in a "Reviews due" figure on the overview, and is marked overdue in exports' comments.
- Items due within 14 days appear as "due soon".
- Re-confirming the answer (with a comment or new evidence) restarts the clock. A scan that proposes Not a finding with verified citations for the item, once accepted, clears the timer, since the answer is then backed by code evidence at a known commit.
- Changing the interval in settings recalculates due dates for items that use the team default, from the date each was last reviewed.

This applies to Not a finding only. Not applicable answers do not expire in this design.

## 8A. Fixes

1. From an open item the user asks for a fix, optionally with guidance.
2. The `fix` model gets the rule, the accepted finding and evidence, and the read tools, plus `write_file(path, content)` and `delete_file(path)` that act on an in-memory overlay of the snapshot, never on GitHub. It may add a regression test.
3. The changed files are stored as the fix's `changes`. The app runs a scan with trigger `fix_verify` against the overlay, scoped to the fixed rules plus any rule whose evidence cites a changed file. The fix is `verified` when the fixed rules assess as Not a finding and no other rule gets worse.
4. The user reviews the diff, can ask for a redraft, and opens the pull request. The app creates the branch `stig/<group-id>-<slug>`, commit and pull request through the code host (the Git Data API on GitHub; the commits and merge requests APIs on GitLab, where the screens say "merge request"). The pull request body lists the rules, the verification result, and the checklist effect.
5. The item's status does not change when the pull request opens. When it merges, a push scan re-assesses the rule on the merge commit and proposes Not a finding for the user to accept.

The app never executes repository code. Whether the tests pass is the repository's CI's job.

## 8B. Reporting

A Reporting tab in the left rail, between Fixes and STIG library, written for leaders who do not know STIG vocabulary. Mockup: `docs/mockups/09-reporting.png` (light: `09-reporting-light.png`).

**Plain language.** The report never says "Not a finding" or "CAT I" without explanation. It uses three words: **settled** (the requirement is met, or does not apply), **needs work** (open), and **not yet assessed**. CAT I is "most serious". The exact STIG terms are one click away in "Show as table".

**What is on the page, top to bottom:**

1. **Where things stand**: one generated sentence with the three counts, and a second with the pace and what the unassessed items need. The numbers are computed; the sentence is a template, not model output, so it can never disagree with the chart.
2. **Four figures**: percent settled (with where the period started), number needing work (with the peak), most serious still open (with the age of the oldest), and answers past their re-check date.
3. **Progress through the period**: one stacked column per month (per week for a quarter) showing all requirements split into settled, needs work and not yet assessed. This is the burn-up: the settled block grows, and the reader also sees whether the remainder is known problems or unknowns, which a single line would hide. Changes of scope are annotated under the chart (a new STIG release, rules added or removed), so a dip is never unexplained.
4. **Review work coming up**: how many answers come due for re-check in each of the next six months, with those already overdue shown first. It is built from each item's review date (section 8.2), so it is a schedule, not a guess. Under the chart the report calls out the heaviest month, why it is heavy (for example many answers entered on one day), and a rough effort figure from the team's own median time between a review coming due and being completed. It also notes when the next DISA release is likely (releases are roughly quarterly; the estimate is the last release date plus the median gap between the releases in the library) and how many requirements past releases changed on average. Clicking a month opens the checklist filtered to the items due in it. A "Spread these out" action on a heavy month proposes new per-item intervals that move some reviews earlier into lighter months, never later, and applies them only when confirmed.
5. **What moved this period**: newly settled, fixes merged, and how many went from settled back to needing work, broken down by the cause classes of section 8.1 in plain words ("a change in our own code", "DISA changed the requirement", "a dependency or configuration update").
6. **Most serious requirements still open**, as a line over the period, and **how long open items have waited** in three age bands.
7. **How solid the answers are**: settled answers backed by code evidence, by a document or statement, or entered by hand with nothing attached.
8. **Needs a decision from leadership**: open or unassessed items whose blocker is outside the team (a missing policy, a vendor agreement), taken from items the user tags "needs a decision" on the rule page with a one-line reason.

**Controls.** Period: this quarter, this year, or a custom range. Scope: one repository, one team, or everything the person can see. A wider scope adds a table with one row per repository, grouped by team when there is more than one (percent settled, needing work, most serious open, trend arrow in words). Every chart has hover details and a table view.

**Sharing.** "Download PDF" produces a one-page landscape report in the light theme with the marking banner and the as-of date. "Copy share link" creates a read-only link to a frozen snapshot of the report that needs sign-in and opens only for people who can see that team, report readers included. A monthly email is out of scope for the first release.

**Where the history comes from.** A nightly job writes one `status_snapshots` row per checklist per day with counts by status and severity, evidence class counts, and overdue reviews. Days before the first snapshot are rebuilt from `item_events`, so an imported or long-running checklist has history from its first recorded change. A checklist upgrade links its snapshots to the previous checklist's, so the series continues across STIG releases.

**Forecast.** Shown only when at least three months of history exist: the average net change in "needs work" over the last three months, projected to zero, stated as "about June 2027", never as a precise date. When the count is flat or rising the report says so instead of projecting.

## 9. The repository record

When enabled, the app keeps a `.stig/` directory in the repository, changed only through pull requests (fix pull requests include it; a "Sync record" action opens one otherwise):

- `.stig/asd.cklb`: the current checklist, openable in STIG Viewer 3.
- `.stig/system-profile.md`: the profile, readable by people and agents.
- `.stig/README.md`: what these files are and how they are maintained.

This gives the checklist the same version history as the code, and lets an assessor see which commit each answer was made against.

## 10. Import and export

- **CKLB** (STIG Viewer 3, JSON) and **CKL** (STIG Viewer 2, XML), both directions. Status values map as: `not_reviewed` to `not_reviewed` / `Not_Reviewed`, `open` to `open` / `Open`, `not_a_finding` to `not_a_finding` / `NotAFinding`, `not_applicable` to `not_applicable` / `Not_Applicable`.
- Export writes finding details, comments, severity overrides and justifications, and the target fields. Code citations are appended to finding details as `path:start-end @ commit`.
- Import matches by group ID, shows a preview of every item that would change, and applies only what the user confirms. Imported changes are recorded as `imported` events.
- **Starting from an existing checklist.** Adding a repository offers two choices side by side: "Start a new checklist" and "Import an existing checklist". Import takes a CKL or CKLB file by file picker or drag and drop, detects the format, the STIG and its version from the file, and creates the checklist already filled in, with every answer recorded as an `imported` event that names the file. A CKL or CKLB can also be dropped anywhere on the checklist page to merge into the current checklist through the same preview.
- When the file's STIG version is in the library, the checklist is created on that version, and if a newer version exists the app offers the upgrade (section 6.3) straight away. When the file's version is not in the library, the app matches rules to the closest version it has, shows which rules matched, which did not, and which have changed text, and flags the changed ones for re-review.
- A CKLB holding several STIGs imports the ones the library knows and lists the rest as skipped.
- Imported Not a finding answers count as set by hand, so the timed re-review of section 8.2 applies from the import date.
- A round trip (export, then import into an empty checklist, then export) must produce identical files.
- **CSV** export for reporting.
- **POA&M export.** Open findings usually have to be carried into a Plan of Action and Milestones for the ISSM or eMASS. "Download POA&M" on the Reporting and checklist screens produces a workbook (and CSV) with one row per Open item, CAT I first: a description (rule title and finding details), the security check (STIG ID, rule ID, group ID), the CCIs, raw severity, source (`ASD STIG V6R5 (ASTRA)`), status, scheduled completion date, milestones, mitigations, resources required, point of contact and comments. A "Plan" panel on each Open item holds the fields a scan cannot know: scheduled completion, milestones, mitigations, resources and point of contact. When no date has been entered, the export uses the date the item first became Open plus a default per category (30, 90 and 180 days for CAT I, II and III, changeable in settings) and says in the comments that the date is a default. The marking banner text is written at the top and bottom. The column names and order are to be matched to the owner's current eMASS template before the layout is called final; the fields above are from general knowledge of that template, not from a copy of it. Scheduled completion dates also feed the upcoming-work panel in Reporting. The POA&M is generated on demand and is always current: nobody maintains it by hand beyond the Plan fields. It can be downloaded for one repository or for a whole team (one sheet per repository plus a combined sheet), and only ever contains repositories the person can see.

## 11. AI providers

### 11.1 Interface

Built on the Vercel AI SDK (`ai` 7.x with `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`, `@ai-sdk/amazon-bedrock`, `@ai-sdk/openai-compatible`), which already normalizes chat, tool calling, structured output, streaming and usage across these providers. ASTRA adds a thin registry:

```ts
type ProviderKind = 'openai' | 'anthropic' | 'google' | 'bedrock' | 'openai_compatible'
interface ProviderConfig { id: string; kind: ProviderKind; name: string; baseUrl?: string; apiKey?: string; aws?: AwsConfig }
interface AwsConfig { region: string; auth: 'default_chain' | 'access_key' | 'api_key'; accessKeyId?: string; secretAccessKey?: string; endpoint?: string; fips?: boolean }
interface ProviderCapabilities { reachable: boolean; models: string[]; toolCalling: boolean; structuredOutput: boolean; error?: string }
function createModel(config: ProviderConfig, modelId: string): LanguageModel
function probeProvider(config: ProviderConfig, modelId?: string): Promise<ProviderCapabilities>
```

Adding a provider later means one more case in `createModel` and one more `kind`.

### 11.2 Behavior

- Model IDs are never hard-coded, and ASTRA shows only models the saved key can actually use. The list is what the provider returns for that key (for OpenAI, the models enabled for the key's project), narrowed to text models that support tool calling. A model that the provider lists but then refuses for this key is removed from the list and is not offered again until the next refresh. The list refreshes when the provider is saved or tested and once a day. A model that disappears from the list while assigned to a role is flagged on the providers screen and on the scan form, and scans using it are blocked with that explanation. Typing a model ID by hand is offered only for OpenAI-compatible endpoints and Amazon Bedrock, where a list is not always available, and a typed ID must pass the connection test before it can be used.
- Four roles (`profile`, `assess`, `verify`, `fix`) each point at a provider and model. One provider and model for all four is a valid setup.
- "Test connection" calls `probeProvider`: list models, one tool-call round trip, one structured-output round trip. A model without tool calling cannot be assigned to a role. A model without structured output works through a text-JSON fallback with one retry.
- **Amazon Bedrock** has three ways to authenticate. `default_chain` uses whatever identity the process already has (an IAM role for the pod or instance, or the standard AWS environment variables) and stores nothing; it is the default and what the UDS package uses. `access_key` stores an access key pair, sealed like any other key. `api_key` stores a Bedrock API key. The model list combines foundation models and inference profiles available in the region, because many models can only be called through an inference profile ID; a typed ID is accepted as with other providers. A region is required, and an optional endpoint host and a FIPS switch cover GovCloud and private VPC endpoints.
- Keys are encrypted with AES-256-GCM using a key derived from the `ASTRA_SECRET` environment variable. The API returns only the last four characters. Keys are never logged.
- The scan form states plainly which provider will receive source code.
- Tests use the AI SDK's mock model. One opt-in integration test runs against OpenAI when `OPENAI_API_KEY` is set.

## 11A. Code hosts

ASTRA works with GitHub and GitLab, in their hosted and self-hosted forms: GitHub.com, GitHub Enterprise Server, GitLab.com, and GitLab Self-Managed or Dedicated. Self-hosted instances are first-class, because that is where most of the code ASTRA is meant for lives.

### 11A.1 Connections

An admin adds one or more **code host connections** in the admin area. An installation can hold several at once, for example GitHub Enterprise Server for one group of teams and a self-managed GitLab for another. Every repository records which connection it came through.

| Kind | How ASTRA authenticates | Notes |
| --- | --- | --- |
| GitHub.com | A GitHub App created by the manifest flow | Scoped permissions, short-lived installation tokens, webhooks included. |
| GitHub Enterprise Server | The same GitHub App flow, against the server's own URL | The manifest flow and the Apps API exist on Enterprise Server. The API lives under `/api/v3` on the server's host. |
| GitLab.com | A group or project access token | On GitLab.com, group and project access tokens can depend on the subscription tier; a dedicated user's token works where they are not offered. Which applies is confirmed at build time. |
| GitLab Self-Managed or Dedicated | A group or project access token, against the instance's URL | A group access token covers every project in the group with one credential. |

What a connection needs, in both families: read access to repository contents and commit history from the start; permission to push a branch and open a pull or merge request once fix drafting is used (stage 2); permission to manage a webhook, or an admin willing to paste one in. The connection form asks only for what the features in use need, and names the exact permission or token scope and role. For GitLab the scope is the narrowest one that allows the archive and compare API calls, confirmed against the instance at build time, since GitLab's documentation describes `read_api` differently for project and group tokens.

**Test connection** makes each call ASTRA will need (list repositories, read one commit, download a small archive, compare two commits, and, when fixes are enabled, a dry check of write permission) and reports the host's version and exactly which capability is missing. A connection that cannot read is not saved.

Credentials are encrypted the same way as AI provider keys and never returned by the API. GitLab tokens expire, so ASTRA stores the expiry date, warns admins in the admin area starting 14 days before it, and lets a token be replaced without reconnecting any repository.

### 11A.2 One interface

Everything outside `apps/web/server/codehost/` speaks one interface and never names a vendor:

```ts
interface CodeHost {
  kind: 'github' | 'gitlab'
  listRepositories(query?: string): Promise<RemoteRepository[]>
  resolveRef(repo: RepoRef, ref: string): Promise<string>                    // to a commit SHA
  fetchArchive(repo: RepoRef, sha: string): Promise<Uint8Array>              // tar.gz of that commit
  compare(repo: RepoRef, from: string, to: string): Promise<Comparison>      // files and commits between two SHAs
  openChangeRequest(repo: RepoRef, input: ChangeRequestInput): Promise<ChangeRequest>
  getChangeRequest(repo: RepoRef, number: number): Promise<ChangeRequest>
  ensureWebhook(repo: RepoRef, url: string): Promise<'created' | 'exists' | 'manual'>
  parseWebhook(headers: Headers, body: Uint8Array): HostEvent | null         // null when verification fails
  userCanRead(identity: LinkedIdentity, repo: RepoRef): Promise<boolean>
  links(repo: RepoRef): { file(path: string, sha: string, line?: number): string; commit(sha: string): string }
  probe(): Promise<HostCapabilities>
}
```

The scan, regression explanations, fixes, the repository record in `.stig/` and webhook-triggered scans all go through it. The interface uses the word "change request"; the screens say "pull request" on GitHub and "merge request" on GitLab.

### 11A.3 Differences that matter

- **Archives.** GitHub returns a tarball for a commit; GitLab's `GET /projects/:id/repository/archive` does the same with a `sha` parameter. ASTRA asks GitLab to leave out LFS objects. GitLab.com limits archive downloads to a few per minute, so snapshot fetches are queued per connection and a snapshot already fetched for a commit is reused within a scan.
- **Webhooks.** GitHub signs deliveries and ASTRA verifies the signature. GitLab offers a signing token (HMAC-SHA256 with a timestamp) on current versions and a plain secret header on older ones; ASTRA uses the signing token when the instance supports it and otherwise compares the secret in constant time. GitLab group webhooks need a paid tier, so ASTRA registers a webhook per project.
- **Hosts that cannot reach ASTRA.** On a segmented network the code host may have no route to ASTRA, so webhooks never arrive. Each connection has a fallback: a server-side job checks the head of each tracked branch every 15 minutes. The connection page says which of the two is in effect.
- **Change requests.** On GitLab the fix branch is written with the commits API and opened as a merge request; draft status, labels and the description are the same content as on GitHub.
- **Self-hosted plumbing.** Every call honors `NODE_EXTRA_CA_CERTS` for private certificate authorities and the standard proxy variables. Nothing assumes github.com or gitlab.com is reachable.
- **Versions.** ASTRA targets the releases each vendor currently supports. The tested versions are listed in `docs/configuration.md`, and the connection test is what tells an admin whether an older instance works.

### 11A.4 Sign-in and proving access

Code host connections are about reading code; who signs in to ASTRA is separate (section 5A.7). OIDC sign-in works with either host, and a self-managed GitLab can itself be the OIDC provider. GitHub sign-in mode also works against GitHub Enterprise Server.

A team lead may connect a repository only after proving their own access to it on that host, by linking their account there (GitHub App user authorization, or a GitLab OAuth application when the admin has set one up on the connection). Where account linking is not set up, only an admin connects repositories (section 5A.4).

### 11A.5 What is tested, and what is not

The GitHub code path is tested against GitHub.com. GitHub Enterprise Server uses the same client with a different base URL; that is covered by tests of URL handling and recorded responses, and is not verified against a real Enterprise Server until someone with one tries it. GitLab is tested against recorded responses in CI and, as an opt-in local test, against a GitLab container and GitLab.com. Releases say plainly which hosts were exercised for real.

Bitbucket, Azure DevOps and Gitea are not included. The interface is the place they would be added.

## 12. Skills and MCP

### 12.1 Skills

A skill is a directory with a `SKILL.md` in the Agent Skills format (front matter with `name` and `description`, then instructions). They live in `packs/asd/skills/`:

- One per rule family (`asd-authentication`, `asd-session-management`, `asd-access-control`, `asd-cryptography`, `asd-input-handling`, `asd-error-handling`, `asd-audit-logging`, `asd-data-protection`, `asd-configuration`, `asd-development-process`): what the rules in the family require in plain terms, where to look in common stacks, what counts as sufficient evidence, known false positives, and how to phrase finding details the way an assessor expects.
- `stig-fix`: how to draft a minimal fix and a regression test for a finding.
- `stig-finding-writing`: the house style for finding details and comments.

The scan loads the family skill as the worker's instructions. The same directory is installable into Claude Code, Codex or any agent that reads skills, so a developer's own agent assesses and fixes the same way the app does.

### 12.2 ASTRA's MCP server

`packages/mcp`, published as `@astra/mcp`. It runs over stdio and talks to a ASTRA instance with a personal API token. Tools:

| Tool | Purpose |
| --- | --- |
| `list_benchmarks` | Benchmarks and versions in the library. |
| `search_rules` | Find rules by text, ID, CCI, severity or family. |
| `get_rule` | Full rule text plus the pack's check method and family. |
| `get_review_method` | The rule pack's skill for one family, for an agent that reviews by itself. |
| `get_checklist_summary` | Counts by status and category for a repository. |
| `list_items` | Items filtered by status, category or pending proposal. |
| `get_item` | One item with evidence, proposal and history. |
| `propose_status` | Create a proposal with citations, exactly like a scan does. It goes through the same citation verification and the same human review. |
| `start_scan`, `stop_scan` | Start a scan, or stop one the same token started. |
| `list_scans`, `get_scan` | Scans and agent reviews, with progress and results. |

There is no tool that sets a status directly. An outside agent has the same authority as a scan: it can propose.

Starting scans needs a token whose owner turned that on, because a scan spends the AI provider's credits; it is off by default. A token has at most one unfinished scan in a repository, and the installation's token limits hold.

What one agent session proposes on one commit is recorded as one scan with the trigger `agent`, shown on the Scans page as an agent review. Later scans never compare with it.

The running app serves the built server at `/downloads/astra-mcp.mjs`, and the API tokens page links to it.

### 12.3 For building ASTRA itself

GhostVue is kept on its latest release: Dependabot opens weekly pull requests for the `@ghostvue/*` packages, and release notes are read before each upgrade. Anything GhostVue lacks or makes awkward is recorded in `ghostvue_feedback.md` at the repository root for the project owner to pass to the GhostVue team, including every workaround built in this repository. `CLAUDE.md` carries both rules for coding agents.

The repository's agent configuration registers `@ghostvue/mcp` (pinned to the GhostVue version in use) so coding agents look up component contracts instead of guessing, and `@ghostvue/eslint-plugin` checks props, slots and `v-model` bindings in CI.

## 13. Architecture

```
apps/web            Nuxt 4 app: pages, components, server API routes, job workers
packages/core       Pure TypeScript domain: XCCDF, diff, checklist rules, CKL/CKLB, citations
packages/ai         Provider registry, agent runner, repository tools, scan pipeline
packages/mcp        The MCP server
packs/asd           overlay.yaml, catalog/ (bundled XCCDF), skills/
```

- **Runtime**: Node 22 LTS. Nuxt 4.7 with the Nitro `node-server` preset. One process serves the UI and API and runs the job workers.
- **Database**: Postgres 17 with Drizzle ORM and migrations.
- **Jobs**: pg-boss on the same Postgres: scan jobs, fix jobs, the nightly catalog check, weekly scans. No Redis.
- **Live updates**: one server-sent event stream per session, fed by Postgres `LISTEN/NOTIFY` (section 13B). No polling.
- **Code hosts**: GitHub and GitLab, hosted or self-hosted, behind one `CodeHost` interface (section 11A). GitHub goes through a GitHub App and Octokit; GitLab through its REST API with an access token.
- **Sessions**: `nuxt-auth-utils` sealed cookies, `HttpOnly`, `Secure`, `SameSite=Lax`, idle timeout 15 minutes by default.
- **Validation**: Zod 4 at every API boundary and for every model output.
- **Deployment**: a `Dockerfile` and a `docker-compose.yml` with the app and Postgres. Required environment: `DATABASE_URL`, `ASTRA_SECRET`, `NUXT_PUBLIC_BASE_URL`. See "Three ways to deploy" below.

### Three ways to deploy, the same effort

Docker Compose suits one host. The Helm chart is the way onto a Kubernetes cluster and is a main way to deploy, not an extra. The UDS bundle is optional and wraps that same chart for clusters running UDS Core. All three give the full product: every feature works in each, and none is a cut-down edition.

| | Docker Compose | Helm chart (Kubernetes) | UDS bundle (optional) |
| --- | --- | --- | --- |
| What you get | The app and Postgres on one host | The app on any Kubernetes cluster, with an optional Ingress | The same chart on a UDS Core cluster, behind its gateway, SSO and network policy |
| Steps | Copy `.env.example` to `.env` and set three values, then `docker compose up -d` | Create one Secret, write a short values file (address, database, sign-in), then `helm install` | Write a short config file (domain, groups, optionally Bedrock), then `uds deploy` the bundle |
| Database | Included, with a named volume | Point at a Postgres the cluster already has (a managed database or an operator); the chart does not run one | Included through the Postgres operator package, or point at an external database |
| Sign-in | GitHub by default, or any OIDC provider | Any OIDC provider, or GitHub | The cluster's Keycloak, wired by the package |
| STIG content | Bundled in the image; updates from DISA when reachable, by upload otherwise | The same | The same |
| Teams and access | Admin area, or a mounted access file | Admin area, or the `access` value | Admin area, or the `access` value |
| AI | Paste a key in the admin area | The same, or Amazon Bedrock with no key (13A.4) | The same, or Amazon Bedrock with no key (13A.4) |
| Upgrade | `docker compose pull && docker compose up -d` | `helm upgrade` | `uds deploy` the new bundle |

Things that make all three equally easy:

- **Nothing to fetch at start.** The image carries the STIG catalog, the skills, fonts and all assets, so every way works with no outbound network.
- **Migrations run on start**, guarded by a database lock so replicas do not race. There is no separate install or upgrade command.
- **First-run setup in the browser.** The first admin is walked through what is still missing: connect a code host (GitHub's App manifest flow creates the App in two clicks; GitLab takes a URL and a token), choose an AI provider, create the first team. Each step can be skipped and found later in the admin area. Anything already supplied by environment or the access file is shown as done.
- **One list of settings.** Every setting is an `ASTRA_*` environment variable documented in one table in `docs/configuration.md`. The Compose `.env`, the Helm values and the UDS package values are three spellings of that same list, and a test fails when one of them lacks a setting the others have.
- **Health and backup are the same.** `/api/health` reports the database, migrations and job queue. A backup is the Postgres database and nothing else; `docs/deploy.md` gives the dump and restore commands for each way.
- **More than one replica is allowed, not required.** The app keeps no state outside Postgres except scratch copies of repositories, so the chart can run several replicas for a busy installation while Compose runs one.


### Security of the app itself

ASTRA holds source code citations and provider keys, and its users are people who audit this exact list. It should pass its own scan. Concretely: all access requires sign-in; team-scoped roles enforced in one place on the server (section 5A.4); no local passwords; CSRF protection on state-changing routes; parameterized queries only; encrypted secrets; an audit log of sign-ins, setting changes, key changes and exports; no secret in logs or error responses; webhook signatures verified; idle and absolute session timeouts; and the marking banner. Milestone 6 ends by scanning ASTRA with itself.

## 13A. Kubernetes deployment, and the optional UDS package

Docker Compose runs ASTRA on one host. This section adds the two cluster deployments (see "Three ways to deploy" in section 13). The **Helm chart** is a main way to deploy: it stands on its own on any Kubernetes cluster and neither needs nor waits for anything from UDS. The **UDS Package** is optional: it wraps that same chart, unchanged, for clusters running UDS Core (Defense Unicorns' Unified Defense Stack). Whatever the package needs from the chart is an ordinary chart value, so the chart never carries UDS-only behavior.

All UDS work follows the UDS agent skills (`uds-package-authoring`, `uds-package-cr`, `uds-bundles`, `uds-package-release`, `uds-troubleshooting`). UDS versions, flavors and bundle formats change every few weeks, so the plan tells the implementer to load those skills and read the live template instead of pinning details here. The skills were checked against UDS Core 1.19.0 and UDS CLI 0.43.0.

### 13A.1 Shape

Two charts, the shape UDS uses for its own reference app:

```
deploy/chart/astra/        The app chart. Plain Helm: Deployment, Service, ServiceAccount, ConfigMap, and an Ingress that is
                           off by default (`ingress.enabled`). No NetworkPolicy or ServiceMonitor templates. Complete on its
                           own for any Kubernetes cluster; the UDS package leaves the Ingress off and uses its gateway.
uds/zarf.yaml              Root package: metadata, dev.uds.* annotations, package values, the `upstream` flavor and its image
uds/common/zarf.yaml       The two charts and their value mappings
uds/chart/                 Config chart: the UDS `Package` resource and the secret that adapts the database credentials
uds/values/                common-values.yaml (hardening), upstream-values.yaml (image only)
uds/zarf-values.yaml       What a deployer may set, with zarf-values.schema.json
uds/bundle/                The ready-to-deploy bundle: postgres-operator plus this package, with a commented example config.
                           The same bundle is used for development and tests.
uds/tasks.yaml, uds/tests/ `uds run` entry points and the journey test
uds/docs/                  configuration.md and justifications.md, shipped inside the package
```

One flavor, `upstream`. Postgres is a separate package (the public `postgres-operator` in the dev bundle) or an external database such as RDS, chosen with a `postgres.internal` value. The package itself never ships a database or backup job; the bundle is what brings the database, so a deployer who wants everything in one artifact deploys the bundle and one who already has Postgres deploys the package alone. The bundle format follows the `uds-bundles` skill at build time.

### 13A.2 What the app itself must do

These are requirements on the main product, because a UDS cluster rejects or breaks an app that ignores them. Each is also good practice for the Compose deployment.

- **Container**: runs as numeric user `1000:1000`, listens on port 3000, writes only to `/tmp` and the snapshot directory (both volumes), and works with a read-only root filesystem. No downloads at startup: fonts, the bundled STIG catalog and skills are in the image. The image is built for `amd64` and `arm64`.
- **Sign-in through the platform**: UDS requires end-user access to go through its Keycloak. ASTRA gains a second sign-in mode, `ASTRA_AUTH_MODE=oidc` (default `github`). In OIDC mode the app is a standard OIDC client; access comes from the token's `groups` claim through the group mappings of section 5A (admins from `ASTRA_OIDC_ADMIN_GROUP` or the access file); a user in no mapped group is refused. OIDC mode is part of the main product and works outside UDS too. The GitHub App is still what reads repositories and opens pull requests; only who signs in changes.
- **Private certificate authorities**: every outbound TLS call honors `NODE_EXTRA_CA_CERTS`, so the UDS trust bundle can be mounted.
- **Self-hosted code hosts**: disconnected environments rarely reach github.com or gitlab.com, so every code host connection carries its own URL (section 11A) and nothing assumes the public hosts. `ASTRA_GITHUB_URL` (default `https://github.com`) sets the host used by GitHub sign-in mode.
- **No route to DISA**: the `disa` STIG source can be turned off with `ASTRA_STIG_SOURCES=bundled,upload`. The library screen then says updates arrive by upload or by upgrading the package.
- **Health**: `/api/health` is the readiness and liveness probe. ASTRA has no metrics endpoint in the first release, which `justifications.md` records.

### 13A.3 The `Package` resource

- Ambient mesh mode.
- `expose`: one entry, the app Service on the tenant gateway, host `astra`.
- `sso`: native OIDC, client name `ASTRA Login`, client ID `uds-astra`, redirect URI `https://astra.<domain>/auth/oidc`, the generated secret named `astra-sso` and mounted by reference. Package values follow the usual UDS names: `sso.requiredGroups` limits who may sign in at all (rendered as `groups.anyOf`), `sso.adminGroups` names ASTRA's admins, and an `access` value carries teams and group mappings and is rendered into the access file of section 5A.6. That the `groups` claim reaches the token with the default client scopes is confirmed during the build.
- `allow`, least privilege, every external rule scoped to the app's service account:
  - Postgres in its namespace (and the matching ingress rule on the database side through the bundle), or the external database host.
  - The Keycloak issuer through the tenant gateway, because native OIDC is not opened by the operator.
  - Code hosts: one rule per host listed in the `codeHosts` package value (for example a GitHub Enterprise Server and a self-managed GitLab). The public GitHub hosts (`api.github.com`, `github.com`, `codeload.github.com`) or `gitlab.com` are added only when listed. An in-cluster GitLab gets a namespace rule instead.
  - The configured AI provider hosts only (see 13A.4). No `Anywhere` rule.
  - An `additionalNetworkAllow` value so an environment can add rules without forking.
- Secrets (`ASTRA_SECRET`, the GitHub App private key, the SSO client secret, database credentials) are read from named Secrets, never from values.

### 13A.4 Amazon Bedrock on UDS

The goal is that a deployer sets three values and has working AI with no key to paste:

```yaml
bedrock:
  enabled: true
  region: us-gov-west-1
  roleArn: arn:aws-us-gov:iam::<account>:role/astra-bedrock   # IAM Roles for Service Accounts
  fips: true            # use the -fips endpoints
  endpoint: ""          # optional: a VPC interface endpoint host, for clusters with no internet route
```

What the package does with them:

- Annotates the service account with `eks.amazonaws.com/role-arn`, so the pod gets short-lived credentials from the cluster. No access key is stored anywhere.
- Adds egress rules for exactly `bedrock-runtime[-fips].<region>.amazonaws.com`, `bedrock[-fips].<region>.amazonaws.com` (model listing) and `sts.<region>.amazonaws.com`, or the single `endpoint` host when set.
- Sets `ASTRA_BEDROCK_REGION` (and the endpoint), which makes the app register an "Amazon Bedrock" provider on first start using the default credential chain. An admin then only picks models for the four roles.

`docs/configuration.md` carries the IAM policy the role needs (`bedrock:InvokeModel`, `bedrock:InvokeModelWithResponseStream`, `bedrock:ListFoundationModels`, `bedrock:ListInferenceProfiles`) and the trust policy for the service account. Clusters that are not on EKS can supply an access key through a Secret instead. Other providers still work on UDS: each needs its host added through `additionalNetworkAllow`, and an in-cluster OpenAI-compatible model server needs only a namespace rule.

Endpoint host names and EKS Pod Identity support are to be confirmed against current AWS documentation during the build (plan Task 26); the host name pattern above is the documented one for Bedrock, including GovCloud.

### 13A.5 Build, test and release

- `uds run default` from `uds/` builds the package, starts a local k3d cluster with UDS Core, deploys the dev bundle and runs the tests. `uds run dev` is the fast loop.
- The journey test signs in through Keycloak as a user in the admin group, opens the STIG library, creates a checklist from the bundled ASD release and sets one status. That touches the gateway, SSO, the database and the image contents. A second test checks that a user in no group is refused. A third signs in as members of two different teams and checks that neither can see the other's repository, and that a report reader sees only Reporting.
- An upgrade test (once a first release exists) creates a checklist on the previous release and checks it is intact after deploying the new build.
- The work is finished only when the UDS Package requirements checklist has been gone through and each item is reported as pass, fail, documented exception or not checked.
- Versions follow the app's own version. Publishing (signing, pushing to an OCI registry) is done by hand with the documented commands at first. No GitHub Actions workflow is added for it until the owner asks, in keeping with section 14.

### 13A.6 Things the owner should know

- **License**: the public UDS package template is AGPL-3.0-or-later, and a repository created from it inherits that license text. ASTRA's `uds/` directory is therefore written from the documented layout, not copied from the template, and the shared `uds-common` tasks are referenced by URL, not vendored. The owner should still make the licensing decision knowingly.
- **Hardened images**: an environment may require an approved base image (for example Iron Bank). The Dockerfile takes the base image as a build argument so a second image set can be built later without changing the app.
- **Bedrock data handling**: source code excerpts leave the cluster for AWS when Bedrock is used. Whether that is allowed at a given classification level is the deploying organization's decision. The marking banner does not decide it.

## 13B. Performance, responsive layout and live updates

### Speed

ASTRA must score "good" on Core Web Vitals on every main screen (overview, checklist, rule, scans, reporting): Largest Contentful Paint at or under 2.5 seconds, Interaction to Next Paint at or under 200 milliseconds, and Cumulative Layout Shift at or under 0.1, measured on a mid-range laptop profile with a 286-rule checklist loaded. How that is met:

- Pages are server-rendered, so the first paint has real content, and data needed for the first view is fetched on the server in one round trip per page.
- Fonts are self-hosted, preloaded and use `font-display: swap` with size-matched fallbacks. The marking banner, navigation and panels reserve their space before data arrives, so nothing jumps.
- Each route loads only its own code. Charts, the diff viewer, the code viewer and the PDF and workbook builders load on demand. The first load of any page stays under 200 KB of compressed JavaScript.
- The checklist table renders only the rows in view. Filtering, sorting and search over 286 rules happen in the browser with no request. The rule strip is drawn as one lightweight element per rule with no per-cell component.
- A person's own action shows its result immediately and is corrected if the server refuses it.
- API responses for lists are paged or trimmed to the columns shown; full rule text is fetched when a rule is opened.

These are checked automatically: the end-to-end suite measures the three vitals and the JavaScript size on each main screen against these budgets and fails when one is exceeded. It runs in the existing CI workflow; no new workflow is added.

### Responsive layout

Every screen works from 360 pixels wide to a large desktop. Below 900 pixels the left rail becomes a top bar with a menu; tables keep their most important columns (rule, status, category) and move the rest into the row's detail; side-by-side panels stack; the rule strip wraps; charts keep their labels readable and offer the table view. Touch targets are at least 44 pixels on touch screens. Nothing depends on hover alone: the rule strip's hover card also opens on tap and on keyboard focus.

### Live updates

Nobody should have to refresh a page to see something that changed. The browser holds one server-sent event stream per signed-in session, and the server publishes a small event whenever shared data changes:

| Event | Sent when | What updates on screen |
| --- | --- | --- |
| `item.changed` | A status, comment, plan or review date changes, by anyone or by an import or upgrade | The checklist row, the rule page, the overview strip and counts, reporting figures |
| `proposal.changed` | A scan records, supersedes or resolves a proposal | Review queues and counts |
| `scan.progress`, `scan.finished` | A scan moves phase, records a result, ends or fails | The scans list, the live scan view, overview |
| `fix.changed` | A fix draft or its pull request changes state, or its work moves on (at most once a second) | Fixes list, the fix page and the rule page |
| `catalog.changed` | A new STIG release is found or imported, or a check for one finishes | The update notice and the library |
| `settings.changed` | The marking banner, providers or roles change | The banner and affected screens |

**Work under way.** Everything ASTRA is running (a scan, drafting a fix, its re-check, opening its pull request) has one look, `LiveProgress`: a turning ring, what is happening, how many rules of how many once that is known, a moving bar and a running clock. It shows on the list, on the detail page and on the rule the work is about; the overview lists all of it under Running now, and the side menu counts it. `GET /api/running` returns it for the caller's teams. A bar shows a percentage only when the amount of work is known. With reduced motion the bars fade slowly instead of sweeping.

Events carry only identifiers and a version number, never content; the browser then fetches what it is allowed to see. Each event is tagged with its team and delivered only to sessions that can see that team (section 5A.4). Publishing goes through Postgres `LISTEN/NOTIFY`, so it works unchanged with more than one app replica. The stream sends a heartbeat every 25 seconds, reconnects on its own, and after a reconnect the page refetches whatever it shows, so a dropped connection never leaves stale data. When two people edit the same item, the second save is refused with the newer value shown, not silently overwritten. There is no polling anywhere in the app.

**Why server-sent events and not WebSockets.** Every live update here flows one way, from the server to the browser, and the browser's own changes already go through ordinary requests. Server-sent events do that job with plain HTTP: they pass through proxies, gateways and the UDS service mesh without special configuration, reconnect and resume on their own, and use the session cookie like any other request. A WebSocket adds a second protocol to secure and operate and gives nothing back until the browser needs to send a steady stream to the server. The client and server code sit behind `useLive` and `publish`, so the transport can be changed in one place. A WebSocket is the right choice, and will be added, if a two-way feature arrives: showing who else is viewing or editing an item, or typing indicators in comments.

Inbound webhooks are used only where the change happens outside ASTRA and nothing else can report it promptly: pushes on the code host (to mark a checklist as behind the branch and trigger a changed-files scan), pull request and check results for fix pull requests, and GitHub App installation changes. They are verified by signature and arrive in stage 2 with the features that need them. Stage 1 needs none. STIG releases are found by the nightly check, since DISA offers no webhook.

## 14. CI and GitHub Actions

Two workflows, nothing else for now:

1. **`ci.yml`**, on pull requests and pushes to `main`: install, lint, type-check, unit tests, build.
2. **`catalog-sync.yml`**, weekly and on demand: run the DISA probe, and open a pull request adding any new XCCDF to `packs/asd/catalog/`.

A `dependabot.yml` (configuration, not a workflow) checks the `@ghostvue/*` packages weekly and groups them into one pull request.

No deploy workflow, release automation, container publishing or end-to-end tests in CI yet. End-to-end tests run locally.

## 15. Testing

- `packages/core` is pure and test-first: XCCDF parsing (a hand-written three-rule fixture, plus the real V6R5 file asserting 286 rules split 34, 230 and 22), diffing, status rules, CKL and CKLB round trips, citation verification, checklist upgrade.
- `packages/ai` uses the AI SDK mock model to script tool calls and assert the pipeline's behavior, including budget exhaustion, a failing worker and an unverifiable citation.
- A fixture repository under `packages/ai/test/fixtures/sample-app/` contains known findings (a concatenated SQL query, a hard-coded password, a session cookie without `Secure`) for pipeline tests and for the opt-in OpenAI test.
- Server routes are tested against a real Postgres started by Docker Compose.
- **Spending during development.** Test and evaluation runs against a paid provider default to the cheapest enabled model (`gpt-6-luna` on the development key). A run on a larger model must be asked for by name, prints an estimate of tokens and cost first, and stops at a hard token cap (1.5 million per run by default). Automated tests never call a paid model unless `ASTRA_STIG_KEY` is set and the test is opted into, and those tests use the cheapest model. The app has the same protection for real use: every scan has a token budget, shows an estimate before it starts, and stops when the budget is reached.
- **First accuracy results (2026-12-23).** Three runs of the cheapest enabled model on the 24-rule sample met the bar: every real problem found, none hidden, 17 to 19 of 20 code-answerable rules right, all four unanswerable rules recognized. Misses were medium-confidence false alarms, abstentions and one malformed reply. Details and limits are in `eval/README.md`. One consequence for what ASTRA may claim: for rules whose official check says missing scan results are a finding, a code-based Not a finding is recorded as "control met in code" with a note that the check also asks for scan evidence, and the reviewer decides.
- **Accuracy evaluation.** `eval/` holds a sample application seeded with known compliant and non-compliant code and an answer key for 24 ASD rules (Open, Not a finding, Not applicable, and rules that cannot be answered from a repository). A script scores a model against the key: overall correctness, Open rules wrongly answered Not a finding (the number that matters most), rules wrongly answered Open, unanswerable rules not recognized as such, citation validity and cost per rule. It is built and run before any scanning feature as a gate (plan Task 5A), and is re-run against the real pipeline whenever prompts, skills or default models change. It needs a provider key, so it runs by hand and not in CI.
- A small Playwright suite covers the main path: import a benchmark, create a checklist, set a status, export.

## 16. Milestones

Each ends with something usable. They ship in two stages. **Stage 1**, the first release, is milestones 0 to 4 with the accuracy spike, plus reporting, the POA&M export and the Docker Compose packaging: the catalog, manual checklists with import and export, and scanning with proposal review. **Stage 2** follows once people have used the scans: Amazon Bedrock, fix pull requests, the repository record and webhooks, share links, the MCP server, and the optional UDS package. The plan lists the exact task order.

| # | Milestone | Usable result |
| --- | --- | --- |
| 0 | Scaffold | The workspace builds, tests run, CI is green. |
| 1 | STIG catalog | ASD V6R5 imported and browsable; new releases detected and diffed. |
| 1A | Accuracy spike (gate) | A measured answer to how well a model assesses ASD rules, before any scanning feature is built. The owner decides whether to continue as designed. |
| 2 | Checklists | A complete manual STIG checklist tool with import, export and history. Useful with no AI at all. |
| 3 | AI providers | Keys, roles and the capability test. |
| 4 | Scanning | The full scan, live view and proposal review. |
| 5 | Fixes and upgrades | Fix pull requests, the repository record, webhook-triggered scans, checklist upgrades. |
| 6 | Agents and release | The MCP server, the installable skills, catalog sync action, deployment docs, self-scan. |
| 7 | Kubernetes, and UDS (optional) | A Helm chart for any Kubernetes cluster, then an optional UDS Package and ready-to-deploy bundle for UDS Core with Amazon Bedrock wired in. |

Teams, roles, the admin area and OIDC sign-in (section 5A) are part of milestone 2 and stage 1.

## 17. Open questions

1. D1 to D7 in section 3.
2. Which target fields (host name, IP, system name, classification) should checklists default to for exports? STIG Viewer has many; the plan includes host name, FQDN, role and a free-text target comment.
3. Should viewers (assessors) be able to comment on items? Not planned for the first release.
6. The assumptions listed in section 5A.8 about teams and roles.
8. Which GitHub Enterprise Server and GitLab versions must be supported, and is there a test instance of either that ASTRA can be tried against?
7. Which identity provider will the hosted internal site use outside UDS, and does it put groups in the token?
4. Is `@astra` the npm scope to use for the MCP server?
5. For the UDS package: which registry will it be published to, does the target environment require a hardened base image, and may source excerpts be sent to Amazon Bedrock at the intended classification level?

## 18. Sources

- [Daybreak: Frontier Intelligence for Cyber Defense](https://openai.com/daybreak/) and [Daybreak Defense Factory](https://openai.com/daybreak/defense-factory/): workflow steps and described screens.
- [Scaling cyber defenders with Daybreak](https://developers.openai.com/blog/scaling-cyber-defenders-with-daybreak): scan setup, live scan workbench, finding details.
- [Use Daybreak in the Responses API](https://developers.openai.com/api/docs/guides/daybreak): current OpenAI model names.
- [Application Security and Development V6R5 on cyber.trackr.live](https://cyber.trackr.live/stig/Application_Security_and_Development/6/5): version, rule count and severity split.
- npm registry on 2026-12-23 for package versions: Nuxt 4.7.1, `ai` 7.1.18, Drizzle ORM 0.45.4, pg-boss 12.43.0, Vitest 5.1.2, `@modelcontextprotocol/sdk` 1.32.3, Zod 4.6.7, GhostVue 0.7.0.
- GitLab documentation, read 2026-12-23: [Repositories API](https://docs.gitlab.com/api/repositories/) (archive and compare), [Webhooks](https://docs.gitlab.com/user/project/integrations/webhooks/) (signing token, secret token, group webhook tier), [Access token scopes](https://docs.gitlab.com/security/tokens/access_token_scopes/). GitHub documentation: [Registering a GitHub App from a manifest on Enterprise Server](https://docs.github.com/en/enterprise-server@3.19/apps/sharing-github-apps/registering-a-github-app-from-a-manifest).
- [UDS documentation](https://docs.defenseunicorns.com/) and the UDS agent skills (`uds-package-authoring`, `uds-package-cr`, `uds-bundles`, `uds-package-release`), checked against UDS Core 1.19.0 and UDS CLI 0.43.0: package layout, requirements, `Package` resource fields.
- [Amazon Bedrock endpoints and region availability](https://docs.aws.amazon.com/bedrock/latest/userguide/endpoints-region-availability.html): endpoint host pattern, to be re-read at build time. npm: `@ai-sdk/amazon-bedrock` 5.0.171 with `ai` 7.1.18 on 2026-12-23.

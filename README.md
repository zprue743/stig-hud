# ASTRA

Application Security Tracking, Remediation and Audit. A self-hosted web app that reviews a repository against the DISA Application Security and Development (ASD) STIG, keeps the checklist, and helps a team close what is open.

## What it does

- **Keeps the checklist.** One checklist per repository with all 286 rules of ASD STIG V6R5, each with its status, finding details, evidence and full history. Imports and exports STIG Viewer files (CKL and CKLB) and CSV.
- **Scans the code with your own model.** A scan reads the repository and proposes a status for each rule it can judge from code, with the lines it relied on. A scan never changes a status: a reviewer accepts, edits or rejects each proposal. The most serious rules (CAT I) are never marked "Not a finding" in bulk.
- **Drafts fixes for you to read.** For an Open item, the model drafts a change on a copy of the repository, and ASTRA re-assesses the rule against the changed code. You read the diff and, if it is right, open it as a draft pull request (GitHub) or merge request (GitLab). ASTRA never merges, never runs your code, and never changes a status because a fix was opened: the next scan of the merged commit proposes the new answer.
- **Scans on its own, if you want it to.** Per repository, a team lead can turn on a scan when the default branch changes, a scan of each pull or merge request that leaves one comment naming the rules that would become Open, and a weekly full scan. All are off by default. Where the code host cannot reach ASTRA, pushes are found by a check every 15 minutes.
- **Keeps a record in the repository, if you want it to.** The checklist (CKLB) and the system profile under `.stig/`, changed only through a pull or merge request.
- **Explains what changed.** When a rule goes from Not a finding back to Open, ASTRA says whether your code changed, a dependency or configuration changed, DISA changed the rule, or nothing relevant changed.
- **Brings answers back for another look.** A Not a finding answer entered by hand comes up for re-review after 30, 60, 90 or a custom number of days.
- **Tracks STIG releases.** A nightly check looks for a new DISA release, shows what changed between releases, and carries a checklist forward.
- **Reports for leadership.** A Reporting page in plain words: what is settled, what needs work, what has not been assessed, how that moved over the year, and what review work is coming. Open findings download as a POA&M workbook. "Copy share link" freezes the report as it reads now behind a link that opens only for signed-in people who can already see those teams, for a year.
- **Works with coding agents.** An MCP server (`packages/mcp`) lets an agent look up rules, read a checklist, propose a status with citations and, if its token allows it, start and follow scans, using a personal API token that never exceeds its owner's access. A proposal from an agent is checked against the code and reviewed by a person, like a scan's. See `packages/mcp/README.md`.
- **Serves many teams.** Each team sees only its own repositories. Roles are report reader, viewer, reviewer and team lead, plus installation admins.

Models come from OpenAI, Anthropic, Google, Amazon Bedrock, or any OpenAI-compatible endpoint; ASTRA lists only the models your key can actually use. Code comes from GitHub or GitLab, hosted or self-hosted.

## Quick start with Docker Compose

You need Docker with Compose.

```sh
cp .env.example .env
# Edit .env: set ASTRA_SECRET (openssl rand -base64 48) and NUXT_PUBLIC_BASE_URL.
docker compose up --build -d
```

Open the address you set as `NUXT_PUBLIC_BASE_URL` (by default <http://localhost:3000>). The database schema is created at the first start and the bundled ASD STIG release is loaded, so a checklist can be made straight away.

**To try it on your own machine without setting up sign-in**, also put these in `.env`. Anyone who can reach the page can then sign in by typing a name, so do this only locally:

```sh
ASTRA_AUTH_MODE=dev
ASTRA_ALLOW_DEV_SIGN_IN=1
```

The three required settings are `DATABASE_URL` (Compose sets it for you), `ASTRA_SECRET` and `NUXT_PUBLIC_BASE_URL`. Every setting is described in [docs/configuration.md](docs/configuration.md). Backups, upgrades and running on a closed network are in [docs/deploy.md](docs/deploy.md).

## First steps in the app

1. **Sign in.** The first person to sign in becomes the admin (with OpenID Connect, admins come from a group instead).
2. **Create a team** under Admin, Teams, and invite people or map identity-provider groups to it.
3. **Connect a code host** under Admin, Code hosts. For GitHub, ASTRA walks you through creating a GitHub App with read-only access to code; for GitLab, paste an access token with read access to the repositories. For a self-hosted server, give its web address.
4. **Add an AI provider** under Admin, AI providers: paste a key, and choose which model does the scanning and which does the checking. The token budget for one scan is set on the same page.
5. **Add a repository** to a team, start its checklist (empty, or from an existing CKL or CKLB file), and run a scan.

Scanning needs steps 3 and 4. The checklist, import and export, reporting and the POA&M work without them.

## Ways to deploy

- **Docker Compose** on one host: the quick start above.
- **Any Kubernetes cluster**: the Helm chart in `deploy/chart/astra`. [`docs/deploy.md`](docs/deploy.md) walks through an installation, including a self-managed GitLab.
- **A cluster running UDS Core** (optional): the UDS Package in [`uds/`](uds/README.md) wraps the same Helm chart and adds the gateway, Keycloak sign-in, network rules and a bundle with Postgres. It is written but not yet deployed anywhere.

## Development

Node 22.22 or newer and pnpm 10.

```sh
pnpm install
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db   # Postgres on localhost:5432
cp .env.example .env             # set ASTRA_SECRET; ASTRA_AUTH_MODE=dev is easiest
pnpm dev
```

| Command | What it runs |
| --- | --- |
| `pnpm test` | Unit tests that need no database |
| `pnpm test:db` | All tests, including those that use Postgres |
| `pnpm lint`, `pnpm typecheck` | Lint and type checks |
| `pnpm build` | The production build |
| `pnpm --filter @astra/web e2e` | Browser tests against the built app (web vitals, small screens, live updates) |
| `SMOKE_URL=http://localhost:3000 pnpm --filter @astra/web smoke` | The smoke test against a running Compose deployment |

The layout is `packages/core` (STIG parsing, checklist rules, file formats, reports), `packages/ai` (providers, the scan agent and pipeline), `apps/web` (the Nuxt app, its API and background jobs) and `packs/asd` (the bundled STIG release and the rule guidance the scan uses). The design is in `docs/superpowers/specs/` and the build plan in `docs/superpowers/plans/`. `eval/` measures how accurately a model assesses rules against a sample application.

### The two workflows

`ci.yml` runs lint, type-check, the tests that need no database, and the build. `catalog-sync.yml` runs once a week (and by hand): it asks DISA for an ASD STIG release newer than the bundled one and, when there is one, opens a pull request that adds the file to `packs/asd/catalog/` with the count of added, changed and removed rules. A run that finds nothing takes about a minute. It needs the repository setting "Allow GitHub Actions to create and approve pull requests". A running ASTRA does not depend on it: the app checks DISA itself every night.

## What has and has not been proven

- The scan pipeline is covered by tests that use a stand-in model. Full 246-rule scans of a real repository have also run with a real model, and the 24-rule accuracy sample in `eval/` agreed on 23 rules in its last run. Accuracy across all the rules has not been measured.
- GitHub Enterprise Server and self-managed GitLab are supported by configuration and tested against simulated responses, not against real servers.
- The Docker image and the Compose setup were built and run as shipped, with the read-only file system and no privileges, and two copies were started at once on one empty database.
- A Kubernetes 1.33 API server accepted everything the Helm chart installs, and its pod passes the `restricted` pod security level. ASTRA has not yet run on a real cluster.
- Amazon Bedrock is tested with stand-ins, not against a real AWS account.
- The POA&M column names follow the general shape of an eMASS POA&M and should be compared with the template your organization uses. They are defined in one place, `POAM_COLUMNS` in `packages/core/src/poam.ts`.
- Fix drafting is covered by tests with a stand-in model and simulated servers. A real model has drafted and re-checked a fix that was opened as a pull request on github.com; no merge request has been opened on a real GitLab.
- Webhook checks follow GitHub's and GitLab's published formats and are tested with deliveries built by hand; no delivery from a real server has been received.
- The MCP server was run against a production build and a repository on github.com, but no coding agent has done a whole review with it on its own yet.
- The catalog sync workflow has not run on GitHub yet. Its script was run locally, where DISA cannot be reached.
- ASTRA has not been scanned with ASTRA: that needs a model key.
- The optional UDS package in `uds/` is written but has never been built or deployed. Its charts render and are checked against each other by tests; `uds/README.md` says item by item what is unchecked.

## License

ASTRA is source-available, not open source. It is offered under the [PolyForm Internal Use License 1.0.0](LICENSE.md). In short, and without replacing the license text:

- **You may** run ASTRA for the internal business operations of you and your company, and change your own copy for that purpose.
- **You may not** give, publish or sell ASTRA or a changed version of it to anyone else, or offer it to others as a product or service.

Any other use needs separate written permission from the owner of this repository, who is the licensor.

Material from others keeps its own terms: the npm dependencies, the fonts, and the DISA STIG content in `packs/asd/catalog/`.

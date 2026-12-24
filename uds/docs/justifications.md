# Where this package departs from the UDS Package requirements

Each entry says what the requirement is, what the package does instead, and why.

## No metrics endpoint, so no monitor

Requirement: every application metrics endpoint has a monitor. ASTRA does not have a metrics endpoint in this release, so the `Package` resource has no `monitor` entry. Its health is visible through `/api/health`, which the readiness and liveness probes and the gateway uptime check use. When ASTRA gains a metrics endpoint, a `monitor` entry is added with it.

## The client ID has no group part

Requirement: the Keycloak client ID follows `uds-<group>-<app>`. The client is `uds-astra`. ASTRA is not maintained by a team inside a larger package group, so there is no group name to put in the middle. A deploying organization that wants one changes `clientId` in `chart/templates/uds-package.yaml`; nothing else depends on it, because ASTRA reads the ID from the generated Secret.

## Not created from the UDS Package template

Requirement: packages are created from the public template. The template is licensed AGPL-3.0-or-later, and a repository created from it carries that license text. This folder was written from the documented layout instead, and the shared `uds-common` tasks are referenced by address at a pinned version, not copied. The layout, file names and task names match the template's, so the usual tools find what they expect.

## No release pipeline, maintainers file or dependency automation

Requirements: tests run as part of release validation, maintainers are named in `CODEOWNERS`, dependency updates are tracked automatically, and the package is published to a registry. None of that exists yet. The package is optional and unreleased, and this repository keeps its automation to two workflows. Until that changes, a release is made by hand with the commands in `configuration.md`, and the pinned versions (the Postgres operator package, `uds-common`, Playwright) are updated by hand.

## The values schema is hand-written

Requirement: the package values schema is generated and current. `zarf-values.schema.json` was written by hand, because the package could not be built where it was written. Run `uds run lint:values-generate --with flavor=upstream` and commit the result before relying on it.

## An outside database is allowed by network range

The reference pattern for a database outside the cluster is a rule that allows the app to reach anywhere. This package asks for `postgres.remoteCidr` instead and refuses to render without it, so the rule names the database's network and nothing else. This is stricter than the requirement, not an exception to it, and is recorded here because it differs from what people used to other packages will expect.

# ASTRA as a UDS Package

This folder is optional. It packages ASTRA for a cluster that runs [UDS Core](https://github.com/defenseunicorns/uds-core). If you have a plain Kubernetes cluster, use the Helm chart in [`deploy/chart/astra`](../deploy/chart/astra) and [`docs/deploy.md`](../docs/deploy.md) instead; nothing here is needed for that.

The package wraps that same Helm chart, unchanged, and adds what UDS Core asks of an application: a `Package` resource for the gateway, sign-in through Keycloak and the network rules, and a bundle that brings a Postgres database.

> **Status: deployed once, on a local test cluster.** On 2026-12-24 the package and the bundle were built with UDS CLI 0.44.0 and deployed to a k3d cluster running UDS Core 1.20.0 (the slim dev bundle). ASTRA started, connected to the bundle's Postgres, and its sign-in page loaded through the tenant gateway and led to the Keycloak form. Nobody has signed in yet, no scan has run there, Bedrock is untried, and it has not run on a real cluster. [What has and has not been checked](#what-has-and-has-not-been-checked) lists it item by item.

## Deploy it

You need the [UDS CLI](https://github.com/defenseunicorns/uds-cli), Docker, and a cluster running UDS Core. Copy `bundle/config.example.uds.hcl`, set your domain, groups and teams in the copy, then from this folder:

```bash
uds run create-dev-package && uds run create:test-bundle
CLI_FEATURES=NextMode=true uds bundle deploy bundle/uds-bundle-astra-*.tar.zst --config my-config.uds.hcl
```

The first command builds the ASTRA image from this repository, the package, and the bundle (ASTRA plus Postgres). The second deploys it. ASTRA is then at `https://astra.<your domain>`, and members of the admin groups you named can sign in.

If you already have a Postgres database, deploy the package alone and point it at the database: see [`docs/configuration.md`](docs/configuration.md).

The UDS CLI has no Windows build; on Windows, run it in WSL or in a Linux container that can reach Docker.

To try it on your own machine, `uds run default` starts a local k3d cluster with UDS Core, deploys the bundle and runs the tests.

## What is in this folder

| Path | What it is |
| --- | --- |
| `zarf.yaml`, `common/zarf.yaml` | The package: its one flavor and image, the two charts, and how package values reach them |
| `chart/` | The config chart: the `Package` resource, the access file, and the Secret that carries the database address |
| `values/` | What the package fixes in the ASTRA chart (`common-values.yaml`) and the image (`upstream-values.yaml`) |
| `zarf-values.yaml`, `zarf-values.schema.json` | What a deployer may set, with defaults |
| `bundle/` | The bundle: `postgres-operator` plus this package, its defaults, an example config, and the config the tests use |
| `tasks.yaml`, `tasks/` | `uds run` entry points |
| `tests/` | Browser tests that sign in through Keycloak |
| `docs/` | `configuration.md` and `justifications.md`, shipped inside the package |

## What has and has not been checked

The UDS Package requirements, item by item. "Pass" here means checked by reading or by a test that renders the charts, unless the note says it was seen on the test cluster. "Not checked" means it still has to be tried.

| Requirement | Result | Note |
| --- | --- | --- |
| S1 Exemptions few and narrow | Pass | There are none |
| S2 Hardening applied by default | Pass | Non-root user 1000, read-only root filesystem, all capabilities dropped, default seccomp, no service account token; set in the chart itself. No vendor hardening guide exists for ASTRA |
| S3 Most secure option is the default | Pass | Sign-in is OIDC through Keycloak with a confidential client; ASTRA supports no SAML |
| P1 Declared as a Zarf package | Pass | Built and deployed. `uds zarf dev lint` gives one warning: the image is not pinned by digest, because it is built locally |
| P2 Declarative operator integration | Pass | The `Package` resource is in the config chart; no manual steps after deploy |
| P3 Works in an airgap | Not checked | The image holds the fonts, the STIG catalog and the skills, and `stigSources` defaults to `bundled,upload`; not run with egress blocked |
| P4 Zarf actions use only coreutils | Pass | The package has no actions |
| P5 Resources rendered by Helm, config in its own chart | Pass | Two charts, no raw manifests |
| P6 Metrics endpoints have a monitor | Exception | ASTRA has no metrics endpoint; see `docs/justifications.md` |
| P7 Docs shipped through `documentation` | Pass | Both documents are listed |
| P8 Metadata annotations | Pass | Title, tagline, categories and keywords are set; there is no icon yet |
| P9 Configuration through package values, with a current schema | Pass | The schema is generated with UDS CLI 0.44.0; run `uds run lint:values-generate` again after changing a value |
| P10 Few Zarf variables | Pass | None |
| P11 Flavors share `common/zarf.yaml` and differ only in images | Pass | One flavor, `upstream` |
| N1 Least-privilege `allow` rules | Pass | Every rule has a selector, a port and a specific remote; a test refuses `Anywhere` |
| N2 Interfaces declared under `expose` | Pass | The chart Ingress is off and cannot be turned on from package values |
| N3 Does not rely on its own hostname at deploy time | Pass | No action or job calls it |
| N4 Trusts the `uds-trust-bundle` | Not checked | Mounted and given to Node with `NODE_EXTRA_CA_CERTS`; not tried against a private authority |
| N5 Runs with Istio | Pass | On the test cluster, in ambient mode: the `Package` was Ready and the site answered through the tenant gateway |
| N6 Ambient mode | Pass | |
| N7 No Istio workarounds | Pass | None |
| N8 Network inputs templated for deployers | Pass | `additionalNetworkAllow`, `codeHosts`, `postgres.*`, `bedrock.*` |
| I1 Sign-in through UDS Core SSO | Not checked | The client is registered and ASTRA's sign-in button reaches the Keycloak form. Nobody has signed in; whether the `groups` claim reaches ASTRA with the default client scopes is the first thing to confirm on a cluster |
| I2 Client named `<App> Login` | Pass | `ASTRA Login` |
| I3 Client ID `uds-<group>-<app>` | Exception | `uds-astra`, with no group part; see `docs/justifications.md` |
| I4 Secret name ends in `sso` | Pass | `astra-sso` |
| I5 Keycloak fields templated | Pass | `sso.requiredGroups`, `sso.adminGroups`, the domain and host prefix |
| T1 Journey tests | Not checked | Three tests are written; none has run |
| T2 Upgrade test | Not checked | `test-upgrade` exists; it needs a published release to upgrade from |
| T3 Tests run in release validation | Fail | There is no release pipeline, on purpose; see `docs/justifications.md` |
| M1 Maintainers identified | Fail | No `CODEOWNERS` |
| M2 Dependency updates tracked | Fail | The versions pinned in `bundle/bundle.uds.hcl`, `tasks.yaml` and `tests/package.json` are updated by hand |
| M3 Published to a registry | Fail | Not published |
| M4 Created from the UDS Package template | Exception | Written from the documented layout instead; see `docs/justifications.md` |
| M5 Linted | Not checked | `helm lint` passes for both charts; `uds run lint:all` has not been run |
| V1 to V3 Versioning | Not checked | No release exists. The plan is to follow ASTRA's own version |

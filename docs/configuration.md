# Configuration

ASTRA is configured with environment variables. With Docker Compose they go in `.env` beside `docker-compose.yml`. This page has the one table of every setting; a test (`deploy/test/settings-parity.test.ts`) fails when the table, `.env.example` and the code disagree.

Everything else (teams, people, code hosts, AI providers, the marking banner, review intervals) is set in the app under **Admin** and stored in the database.

## Settings

| Setting | Required | Default | What it does |
| --- | --- | --- | --- |
| `DATABASE_URL` | Yes | none | Postgres connection string. Compose sets it for the `app` service to point at its own `db` service, so the value in `.env` is only used when you run the app outside Compose. |
| `ASTRA_SECRET` | Yes | none | At least 32 characters. Signs session cookies and encrypts stored provider keys and code host credentials. Generate one with `openssl rand -base64 48`. See "Rotating the secret" in `docs/deploy.md` before changing it. |
| `NUXT_PUBLIC_BASE_URL` | Yes | `http://localhost:3000` | The address people use to reach ASTRA, with no trailing slash. Sign-in callbacks and links are built from it. |
| `ASTRA_AUTH_MODE` | No | `github` | How people sign in: `github`, `oidc`, or `dev`. `dev` signs anyone in by typing a name and is for local trials only. |
| `ASTRA_ALLOW_DEV_SIGN_IN` | No | unset | The container runs in production mode, where `ASTRA_AUTH_MODE=dev` is refused unless this is `1`. Never set it on a host other people can reach. |
| `GITHUB_APP_CLIENT_ID` | With `github` sign-in | none | Client ID of the GitHub App or OAuth app used for sign-in. Its callback URL is `<base URL>/auth/github`. |
| `GITHUB_APP_CLIENT_SECRET` | With `github` sign-in | none | The matching client secret. |
| `ASTRA_GITHUB_URL` | No | `https://github.com` | Web address of a GitHub Enterprise Server to sign in against. Leave empty for github.com. |
| `ASTRA_OIDC_ISSUER` | With `oidc` sign-in | none | Issuer URL of the identity provider. The callback URL is `<base URL>/auth/oidc`. |
| `ASTRA_OIDC_CLIENT_ID` | With `oidc` sign-in | none | Client ID registered with the identity provider. |
| `ASTRA_OIDC_CLIENT_SECRET` | No | empty | Client secret, when the client is confidential. |
| `ASTRA_OIDC_ADMIN_GROUP` | With `oidc` sign-in | none | Members of this identity-provider group are ASTRA admins. Required unless the access file lists admin groups. |
| `ASTRA_OIDC_GROUPS_CLAIM` | No | `groups` | The token claim that carries group names. |
| `ASTRA_ACCESS_FILE` | No | unset | Path to a YAML file of teams and group mappings, applied at every start. See below. |
| `ASTRA_BANNER_TEXT` | No | unset | Fixes the marking banner text from the environment. When set, the banner cannot be changed in the app. |
| `ASTRA_BANNER_COLOR` | No | by marking | Background color for a banner fixed with `ASTRA_BANNER_TEXT`, as `#rrggbb`. |
| `ASTRA_BEDROCK_REGION` | No | unset | When set, the first start adds Amazon Bedrock as an AI provider in this AWS region, signing in with the server's own AWS identity (a role for the pod or instance). Nothing is added if a Bedrock provider already exists, so later changes in the admin area stay. |
| `ASTRA_BEDROCK_FIPS` | No | unset | `1` makes the provider added by `ASTRA_BEDROCK_REGION` use the FIPS endpoints. |
| `ASTRA_BEDROCK_ENDPOINT` | No | unset | Host of a VPC interface endpoint for the provider added by `ASTRA_BEDROCK_REGION`, for a network with no route to the public AWS endpoints. |
| `NODE_EXTRA_CA_CERTS` | No | unset | Path to a PEM file of extra certificate authorities. Set it when the identity provider, a self-managed GitLab or GitHub Enterprise Server, or an AI endpoint uses a certificate from a private authority. Read by Node itself. The Helm chart sets it from `extraCaCerts`. |
| `ASTRA_STIG_SOURCES` | No | `disa,bundled,upload` | Where STIG releases may come from. Remove `disa` on a network with no route to DISA. |
| `ASTRA_PACKS_DIR` | No | set in the image | Directory of STIG packs. The image sets it; change it only to supply your own packs. |
| `ASTRA_MIGRATIONS_DIR` | No | set in the image | Directory of database migrations. The image sets it. |
| `ASTRA_SKIP_STARTUP` | No | unset | `1` skips migrations and background jobs at start. For tools and tests, not for a running installation. |
| `ASTRA_PORT` | No | `3000` | Docker Compose only: the host port ASTRA is published on. |
| `ASTRA_DB_PASSWORD` | No | `astra` | Docker Compose only: the password of the bundled database. Set it before the first start; changing it later means changing it in Postgres too. |
| `ASTRA_STIG_KEY` | No | unset | Development only: the OpenAI key used by `eval/` and opt-in integration tests. The running app never reads it. Set it in your own environment, never in a committed file. |

## Signing in and the first admin

- **GitHub** (`github`, the default): create a GitHub App or OAuth app with the callback URL `<base URL>/auth/github` and set its client ID and secret. The first person to sign in becomes the admin. After that, only people an admin or team lead has invited can sign in.
- **OpenID Connect** (`oidc`): access comes from identity-provider groups. Members of `ASTRA_OIDC_ADMIN_GROUP` are admins; other groups are mapped to teams and roles under **Admin, Group mappings** or in the access file. Someone with no mapped group is refused. Groups are read at each sign-in, so a change at the identity provider takes effect the next time the person signs in; to end access at once, deactivate them under **Admin, People**.
- **Development** (`dev`): type a name to sign in. The first name becomes the admin.

## The access file

Teams and group mappings can be kept as a file and applied at every start, which suits installations managed as configuration. A mistake in the file stops the start and names the line. Teams the file creates are marked as managed by the file.

```yaml
admins:
  groups: [astra-admins]
teams:
  - name: Payments
    groups:
      - { group: payments-engineers, role: reviewer }
      - { group: payments-leads, role: lead }
      - { group: payments-management, role: report_reader }
allTeams:
  - { group: security-office, role: viewer }
```

Roles are `report_reader` (the Reporting page and POA&M only), `viewer`, `reviewer` and `lead`. With Docker Compose, put the file in `deploy/compose/config/astra.access.yaml` and set `ASTRA_ACCESS_FILE=/config/astra.access.yaml`.

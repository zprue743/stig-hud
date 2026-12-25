# Running ASTRA

This covers the Docker Compose deployment: one `app` container and one Postgres container. Settings are in [configuration.md](configuration.md).

## What runs

- `app` serves the site and the API and runs the background work in the same process: scans, the nightly STIG release check (02:00 UTC), the re-review check, the refresh of each provider's model list, and the reporting snapshot taken just after midnight UTC.
- `db` is Postgres 17 with a named volume, `astra-db`. Everything ASTRA stores is in this database, including uploaded evidence files. There is no other state to keep.

The app runs as a non-root user and applies database migrations at every start. If two copies start together they take turns.

`GET /api/health` answers `{"ok":true,"catalog":{"asd":"V6R5"}}` when the app can reach its database. The container's health check uses it, and so can a load balancer.

## Putting it behind TLS

Run ASTRA behind a reverse proxy that terminates TLS, and set `NUXT_PUBLIC_BASE_URL` to the public `https://` address. The proxy must not buffer responses from `/api/events`: that is the stream that keeps open pages up to date. With nginx, turn `proxy_buffering` off for that path and allow a long read timeout. Also raise the request body limit to at least 30 MB (`client_max_body_size 30m;` in nginx, whose default is 1 MB), or checklist imports, evidence files and STIG uploads will be refused by the proxy.

By default Compose publishes ASTRA on port 3000 of every interface and Postgres only on `127.0.0.1`. Change the host port with `ASTRA_PORT`. Set `ASTRA_DB_PASSWORD` before the first start.

## On Kubernetes

The Helm chart in `deploy/chart/astra` runs ASTRA on any Kubernetes cluster. It installs one Deployment, a Service and a ServiceAccount, and an Ingress if you ask for one. It does not install a database: point it at a Postgres that the cluster can reach, whether a managed database or one run by an operator. ASTRA is tested on Postgres 16 and 17. ASTRA needs one empty database and a user that owns it.

**1. Put the image where the cluster can pull it.** There is no published image yet, so build it from this repository and push it to your registry:

```sh
docker build -t registry.example.com/astra:0.1.0 .
docker push registry.example.com/astra:0.1.0
```

**2. Create the Secret.** It holds the two values that must stay private, plus the sign-in client secret if your identity provider uses one:

```sh
kubectl create namespace astra
kubectl -n astra create secret generic astra \
  --from-literal=ASTRA_SECRET="$(openssl rand -hex 32)" \
  --from-literal=DATABASE_URL='postgres://astra:PASSWORD@postgres.example.com:5432/astra' \
  --from-literal=ASTRA_OIDC_CLIENT_SECRET='...'
```

Keep a copy of `ASTRA_SECRET`: it encrypts the provider keys and code host tokens stored in the database. A password with characters such as `@` or `/` must be percent-encoded inside `DATABASE_URL`.

**3. Write a values file.** This is a complete one for sign-in through an OpenID Connect provider:

```yaml
image:
  repository: registry.example.com/astra
  tag: 0.1.0
baseUrl: https://astra.example.com
existingSecret: astra
auth:
  mode: oidc
  oidc:
    issuer: https://sso.example.com/realms/main
    clientId: astra
    adminGroup: /ASTRA/Admins
ingress:
  enabled: true
  className: nginx
  host: astra.example.com
  tlsSecretName: astra-tls
  annotations:
    nginx.ingress.kubernetes.io/proxy-buffering: "off"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "3600"
    nginx.ingress.kubernetes.io/proxy-body-size: 30m
```

Register `https://astra.example.com/auth/oidc` as the redirect address of the client at your identity provider, and have it put group names in the token (the claim is `groups` unless you set `auth.oidc.groupsClaim`). For GitHub sign-in set `auth.mode: github` and `auth.github.clientId` instead, and add `GITHUB_APP_CLIENT_SECRET` to the Secret. The three annotations are for ingress-nginx; any other ingress controller needs the same three things: no buffering of responses, a long read timeout, and request bodies of 30 MB. Leave `ingress.enabled` off if the cluster routes traffic another way, and send that traffic to the `astra` Service on its `http` port.

**4. Install.**

```sh
helm install astra deploy/chart/astra -n astra -f values.yaml
kubectl -n astra rollout status deployment/astra
```

The first start creates the tables and loads the bundled STIG release. The chart refuses to install, with a sentence saying what is missing, when the address, the Secret or the sign-in settings are absent.

### Private certificate authorities

If the identity provider, the code host or the model endpoint presents a certificate from your organization's own authority, give ASTRA that authority's certificate, or every call to it fails with a certificate error:

```sh
helm upgrade astra deploy/chart/astra -n astra -f values.yaml --set-file extraCaCerts=corporate-ca.pem
```

### Connecting a self-managed GitLab

Nothing about GitLab goes in the values file. After the first sign-in, an admin opens **Admin, Code hosts**, chooses GitLab, and enters the server's address (for example `https://gitlab.example.com`) and an access token. A group or project access token is the usual choice (a group token covers every project in the group); it needs the `read_api` and `read_repository` scopes and at least the Reporter role on the projects to be scanned. **Test connection** confirms ASTRA can reach the server and read with that token. Then give repositories to teams under **Admin, Repositories**.

Two things outside ASTRA must be true: pods in the cluster can open HTTPS connections to the GitLab server (check egress network policies and any proxy; a proxy goes in `additionalEnv` as `HTTPS_PROXY`), and the server's certificate is trusted (see above). To read and scan, that is all. GitLab support has been tested against simulated responses written from GitLab's API reference, not yet against a real server, so treat the first connection as a trial and report anything that does not match.

Two optional features need more from the token:

- **Fix merge requests and the `.stig/` record** write a branch and open a merge request. The token needs the `api` scope and at least the Developer role. ASTRA never pushes to an existing branch and never merges.
- **Scans on push or on a merge request** need GitLab to tell ASTRA about them. When a team lead turns one on for a repository, ASTRA tries to add a project webhook, which needs the Maintainer role. If the token may not, an admin adds it by hand: **Admin, Code hosts, Webhook** shows the address and the secret token to paste into the project's webhook settings, with push events and merge request events selected. Current GitLab versions also show a signing token for the webhook; paste it into the same place in ASTRA and deliveries are then checked by signature, with a five minute limit on their age, instead of by the plain secret.

GitLab must be able to open HTTPS connections to ASTRA for webhooks to arrive. Where it cannot, nothing needs to change: ASTRA also asks for the head of the default branch every 15 minutes, on every connection, and treats a commit it has not seen like a push, so one missed delivery is caught too. Merge request scans do need the webhook.

### Amazon Bedrock without a stored key

On AWS, ASTRA can use models in your own account through Amazon Bedrock, signing in as the pod instead of with a pasted key. Give the service account an IAM role and name the region:

```yaml
serviceAccount:
  annotations:
    eks.amazonaws.com/role-arn: arn:aws:iam::111122223333:role/astra-bedrock
bedrock:
  region: us-east-1
```

The role needs `bedrock:InvokeModel`, `bedrock:InvokeModelWithResponseStream`, `bedrock:ListFoundationModels` and `bedrock:ListInferenceProfiles`. At the first start ASTRA adds Amazon Bedrock under **Admin, AI providers**; an admin then tests the connection and chooses a model for each job. `bedrock.fips: true` uses the FIPS endpoints, and `bedrock.endpoint` takes the host of a VPC interface endpoint when the cluster has no route to the public ones. Bedrock lists every model in the region, including ones your account has not been granted; a model AWS refuses is removed from the list when it is first tried. The same provider can be set up by hand in the admin area with an access key or a Bedrock API key, on any deployment.

Bedrock support is written against the AWS and AI SDK documentation and tested with stand-ins. It has not been run against a real AWS account, so treat the first connection as a trial.

### Values for a platform that provides the pieces

Some clusters hand an application its address, sign-in client, access file or certificates instead of having you type them. The chart takes each as an ordinary value:

| Value | Instead of | What it expects |
| --- | --- | --- |
| `domain`, `subdomain` | `baseUrl` | The address becomes `https://<subdomain>.<domain>` |
| `auth.oidc.existingSecret` | `auth.oidc.issuer`, `auth.oidc.clientId` and the client secret in `existingSecret` | A Secret with the keys `ASTRA_OIDC_ISSUER`, `ASTRA_OIDC_CLIENT_ID` and `ASTRA_OIDC_CLIENT_SECRET`. The pod waits until it exists |
| `accessConfigMap` | `accessFile` | A ConfigMap with the key `astra.access.yaml` |
| `extraVolumes`, `extraVolumeMounts` | `extraCaCerts` | Any volume, for example a certificate bundle; point Node at it with `NODE_EXTRA_CA_CERTS` in `additionalEnv` |
| `bedrock.roleArn` | the `eks.amazonaws.com/role-arn` annotation under `serviceAccount.annotations` | The IAM role for the service account |

The optional UDS Package in `uds/` is built on exactly these values.

### What the pod is allowed to do

The container runs as user 1000 with a read-only root filesystem, no added capabilities, no privilege escalation and the default seccomp profile, which meets the `restricted` Pod Security Standard. Its only writable space is an `emptyDir` at `/tmp`, where a repository is unpacked for the length of a scan; `scratchSizeLimit` caps it. It does not use the Kubernetes API and mounts no service account token.

### More than one replica

`replicaCount` can be raised. Migrations take a database lock, scheduled jobs run once across all replicas, live updates reach every replica through the database, and a scan runs on one replica at a time. If the replica running a scan disappears, another notices within a few minutes and starts that scan again from the beginning.

### Upgrading, backup and health

Push the new image, change `image.tag`, and run `helm upgrade astra deploy/chart/astra -n astra -f values.yaml`. Migrations run as the new pods start. Backup is the Postgres database, as described under "Backup and restore"; nothing is stored in the cluster. The probes use `/api/health`.

## Backup and restore

Back up the database. Nothing else is needed, apart from your `.env`, which holds `ASTRA_SECRET`: without the same secret, the provider keys and code host credentials in a restored database cannot be read.

```sh
docker compose exec -T db pg_dump -U astra -Fc astra > astra-$(date +%F).dump
```

To restore into an empty database, stop the app first so nothing writes during the restore:

```sh
docker compose stop app
docker compose exec -T db pg_restore -U astra -d astra --clean --if-exists < astra-2027-01-15.dump
docker compose start app
```

## Upgrading

```sh
git pull
docker compose up --build -d
```

Migrations run when the new container starts. Take a backup first: migrations are not reversed by going back to an older version. A scan that was running when the container stopped is queued again at the next start; if it is cut off a second time it is marked failed rather than tried again.

## Running without a route to DISA

ASTRA ships with the ASD STIG release that was current when it was built, so it works with no outbound access at all.

1. Set `ASTRA_STIG_SOURCES=bundled,upload`. ASTRA then never contacts DISA.
2. When DISA publishes a new release, download the STIG zip on a connected machine, carry it across, and upload it on the **STIG library** page. ASTRA reads the rules from the file, shows what changed from the previous release, and offers to move each checklist to it.

Scanning still needs to reach your model provider and your code host. Both can be inside your network: an OpenAI-compatible endpoint for the model, and a self-hosted GitHub or GitLab server.

## Rotating the secret

`ASTRA_SECRET` does two jobs: it signs session cookies and it encrypts the provider keys and code host credentials stored in the database. There is no re-encryption tool yet, so changing it has these effects:

- Everyone is signed out. They sign in again as usual.
- Stored provider keys and code host credentials can no longer be read. Enter them again under Admin, AI providers and Admin, Code hosts. Scans fail until you do.

Checklists, history, evidence and reports are not encrypted with the secret and are unaffected. If the secret may have been exposed, also revoke the provider keys and code host credentials at their source, since they were readable to whoever had both the secret and the database.

## Checking a deployment

With the stack up, the smoke test confirms the app is healthy, a STIG release is loaded, and nothing is readable before sign-in. It needs a checkout of this repository with `pnpm install` done and a Chromium for Playwright (`pnpm --filter @astra/web exec playwright install chromium`); it starts no server and changes nothing in the deployment. Without those, `curl <address>/api/health` checks the first two.

```sh
SMOKE_URL=http://localhost:3000 pnpm --filter @astra/web smoke
```

## Logs

The app writes to standard output: `docker compose logs -f app`. Lines are prefixed by area, for example `[catalog]`, `[scan]`, `[reviews]`, `[reporting]`. Provider keys and credentials are never logged. Who did what in the app is in the audit log, under Admin, Audit.

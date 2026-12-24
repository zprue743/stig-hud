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

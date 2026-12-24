# ASTRA as one image: the web app, its API and its background jobs run in a single Node process.

# The runtime base can be swapped for a hardened Node 22 image: --build-arg BASE_IMAGE=...
ARG BASE_IMAGE=node:22-bookworm-slim

FROM node:22-bookworm-slim AS build
ENV CI=true
WORKDIR /src
RUN corepack enable
# Manifests first, so the dependency layer is reused until one of them changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/ai/package.json packages/ai/
COPY packages/mcp/package.json packages/mcp/
# The package store is a build cache, so a build that loses its connection resumes from what it already
# downloaded. Few connections at a time and patient retries, for networks that drop many parallel downloads.
RUN --mount=type=cache,id=astra-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir=/pnpm/store \
      --network-concurrency=4 --fetch-retries=6 --fetch-timeout=120000 \
      --fetch-retry-mintimeout=5000 --fetch-retry-maxtimeout=60000
COPY . .
RUN pnpm build

FROM ${BASE_IMAGE}
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    ASTRA_PACKS_DIR=/app/packs \
    ASTRA_MIGRATIONS_DIR=/app/migrations
WORKDIR /app
# The built server carries its own dependencies. Migrations run at start; the packs hold the bundled STIG release.
COPY --from=build /src/apps/web/.output ./.output
COPY --from=build /src/apps/web/server/db/migrations ./migrations
COPY --from=build /src/packs ./packs
COPY LICENSE.md ./
# Numeric, so Kubernetes can verify the container does not run as root. Nothing is written outside /tmp,
# so the root filesystem can be read-only.
USER 1000:1000
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=4s --start-period=40s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", ".output/server/index.mjs"]

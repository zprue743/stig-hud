# syntax=docker/dockerfile:1
# ASTRA as one image: the web app, its API and its background jobs run in a single Node process.

FROM node:22-bookworm-slim AS build
ENV CI=true
WORKDIR /src
RUN corepack enable
# Manifests first, so the dependency layer is reused until one of them changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/ai/package.json packages/ai/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:22-bookworm-slim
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
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=4s --start-period=40s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", ".output/server/index.mjs"]

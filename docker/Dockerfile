# syntax=docker/dockerfile:1
#
# One multi-stage build with two targets (docs/phases/PHASE-1.md §1.9):
#   docker build -f docker/Dockerfile --target api    --build-arg GIT_COMMIT=$(git rev-parse HEAD) .
#   docker build -f docker/Dockerfile --target worker --build-arg GIT_COMMIT=$(git rev-parse HEAD) .
#
# Migrations are NOT run at startup. Railway runs them as the api service's pre-deploy command:
#   node_modules/.bin/prisma migrate deploy --config node_modules/@peepo/db/prisma.config.ts

ARG NODE_VERSION=24.24.0

# ── Runtime base: Node + OpenSSL, no build tools ─────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS runtime-base
# Prisma picks its schema-engine build by OpenSSL version and runs it for `migrate deploy`.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1

# ── Build: install, generate, bundle, prune ──────────────────────────────────
FROM runtime-base AS build
ENV NEXT_TELEMETRY_DISABLED=1
# Same pnpm as packageManager in package.json (D4).
RUN npm install --global pnpm@12.29.0
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @peepo/db run generate \
  && pnpm --filter @peepo/api --filter @peepo/worker run build
# A pruned production tree per app: dist/ plus runtime dependencies only (`files` + --prod).
RUN pnpm --filter @peepo/api deploy --prod /out/api \
  && pnpm --filter @peepo/worker deploy --prod /out/worker

# ── api ───────────────────────────────────────────────────────────────────────
FROM runtime-base AS api
ARG GIT_COMMIT=""
ENV NODE_ENV=production \
    GIT_COMMIT=${GIT_COMMIT} \
    PORT=4000
WORKDIR /app
# Files stay owned by root: the non-root process can read its code but not modify it.
COPY --from=build /out/api /app
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health/live').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/main.js"]

# ── worker ────────────────────────────────────────────────────────────────────
FROM runtime-base AS worker
ARG GIT_COMMIT=""
ENV NODE_ENV=production \
    GIT_COMMIT=${GIT_COMMIT}
WORKDIR /app
COPY --from=build /out/worker /app
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]

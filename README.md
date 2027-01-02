# Peepo

Tracks job applications automatically from a connected Gmail inbox.

- Design and decisions: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (the agreed baseline is §19)
- Current phase: [docs/phases/PHASE-5.md](docs/phases/PHASE-5.md) (application matching). Prior: [PHASE-4.md](docs/phases/PHASE-4.md), [PHASE-3B.md](docs/phases/PHASE-3B.md), [PHASE-3A.md](docs/phases/PHASE-3A.md), [PHASE-2.md](docs/phases/PHASE-2.md), [PHASE-1.md](docs/phases/PHASE-1.md)
- Google OAuth testing mode and the weekly reconnect: [docs/google-oauth-testing-mode.md](docs/google-oauth-testing-mode.md)
- GitHub repository settings and branch protection: [docs/github-setup.md](docs/github-setup.md)

## Repository layout

```
apps/api       Express REST API (+ Gmail webhook from Phase 3)       → Railway service
apps/worker    BullMQ workers and scheduled jobs                     → Railway service
apps/web       Next.js app; proxies /api/* to the API (same origin)  → Vercel
packages/core  Framework-free domain code: config, logging, errors, shutdown
packages/db    Prisma schema, migrations, client
packages/shared  Browser-safe Zod contracts and enums (the only package web may import)
packages/testkit Test-only helpers (never a production dependency)
docker/        Dockerfile (api + worker targets), docker-compose.yml for local services
scripts/       bundle.mjs: esbuild bundler for api and worker
```

## Prerequisites

- **pnpm 12.29.0** (`packageManager` in package.json). pnpm downloads the pinned **Node.js 24.24.0**
  for this project by itself (`devEngines`), so the system Node version doesn't matter for scripts.
- **PostgreSQL 17 and Redis 8**, either from Homebrew or from Docker (pick one; they use the same ports).

### Local services, option A: Homebrew (what the maintainer uses)

```sh
brew install postgresql@17 redis
brew services start postgresql@17
echo 'maxmemory-policy noeviction' >> "$(brew --prefix)/etc/redis.conf"   # BullMQ requirement
brew services start redis

psql -d postgres -c 'CREATE ROLE peepo LOGIN CREATEDB'
psql -d postgres -c 'CREATE DATABASE peepo OWNER peepo'
psql -d postgres -c 'CREATE DATABASE peepo_test OWNER peepo'
```

Homebrew Postgres trusts local connections, so the URLs in `.env.example` have no password.
Check Redis with `redis-cli config get maxmemory-policy` (must print `noeviction`).

### Local services, option B: Docker

```sh
docker compose -f docker/docker-compose.yml up -d --wait
```

This creates the same role and both databases, bound to 127.0.0.1 only.

## First run

```sh
pnpm install            # also generates the Prisma client
cp .env.example .env    # local values only; .env is git-ignored
pnpm db:migrate         # apply migrations to the dev database
pnpm dev                # api :4000, worker, web :3000
```

Open http://localhost:3000/status. It calls the API through the `/api` rewrite and shows
"Connected" with the API version.

## Commands

| Command                           | What it does                                                                              |
| --------------------------------- | ----------------------------------------------------------------------------------------- |
| `pnpm dev`                        | api, worker and web with reload                                                           |
| `pnpm lint` / `pnpm format:check` | ESLint (all packages + web) / Prettier                                                    |
| `pnpm typecheck`                  | TypeScript in every package                                                               |
| `pnpm test`                       | unit tests (no services needed)                                                           |
| `pnpm test:int`                   | integration tests against real Postgres and Redis (`TEST_DATABASE_URL`, `TEST_REDIS_URL`) |
| `pnpm eval`                       | offline fixture evaluation; `EVAL_PROVIDER=openai` runs live model measurement            |
| `pnpm build`                      | bundles api and worker (esbuild), builds web                                              |
| `pnpm db:migrate`                 | apply migrations (`prisma migrate deploy`)                                                |
| `pnpm db:migrate:dev`             | create a new migration after editing `schema.prisma`                                      |
| `pnpm db:drift`                   | fail if the database differs from `schema.prisma`                                         |
| `pnpm db:status`                  | migration status                                                                          |

Integration tests truncate tables in the **test** database; they never touch the dev database.
They are never skipped: without `TEST_DATABASE_URL` and `TEST_REDIS_URL` they fail.

## Configuration and secrets

Every variable is documented in [.env.example](.env.example). Each process validates its
environment at start-up and exits with the names (never the values) of missing or invalid
variables. The Google client id, client secret, token encryption key, and OAuth cookie key in
that file are local placeholders. Production startup rejects those exact values; generate the
two keys with `openssl rand -base64 32` and use the real Google client before deploying. Real
credentials live only in the hosting providers' settings (Railway, Vercel) and in GitHub Actions
secrets; nothing secret is committed. CI runs a gitleaks scan on every push.

## Deployment (Phase 2 onwards)

- Images: `docker build -f docker/Dockerfile --target api|worker --build-arg GIT_COMMIT=$(git rev-parse HEAD) .`
- Migrations run as the api service's **pre-deploy command**, never at start-up:
  `node_modules/.bin/prisma migrate deploy --config node_modules/@peepo/db/prisma.config.ts`
- The web app needs `API_ORIGIN` at build time (an `https://` origin unless it is localhost).

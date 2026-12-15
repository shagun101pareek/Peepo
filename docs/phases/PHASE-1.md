# Phase 1: Foundation (plan)

> Status: **approved 2026-12-11; steps 1.1–1.10 implemented and passing locally (2026-12-15)**. CI's first run (step 1.10 check) is pending the first push to GitHub.
> Step 1.11 moved to the start of Phase 2. Deviations from this plan are listed in [Deviations](#deviations-from-the-approved-plan).
> Baseline: [ARCHITECTURE.md §19](../ARCHITECTURE.md#19-agreed-baseline-decision-log).

## Goal

A running, tested, deployable skeleton that every later phase plugs into, with the security and reliability
conventions (config validation, log redaction, error envelope, same-origin, graceful shutdown, pinned toolchain)
in place **before** any user data exists. There are no product features and no placeholder or mock behaviour:
everything built in this phase is real and stays.

**In scope:** repository and toolchain, local infrastructure, config/logging/errors, database migration, shared contracts
base, API skeleton, worker skeleton with one real job, web shell with the `/api` proxy, Docker images, CI.

**Out of scope** (with the phase that delivers it): Google sign-in and sessions (2), Gmail (3), AI (4), matching (5),
dashboard UI (6), Sentry and production deploy (8). Zustand is added in Phase 6, when the first UI state needs it.

## Steps

Each step ends with a check that must pass before the next step starts.

### 1.1 Repository & toolchain (D4)
- `git init`, `.gitignore`, `.editorconfig`, `.node-version` (`24.24.0`), `corepack enable`.
- Root `package.json`: `"type": "module"`, `packageManager: "pnpm@12.29.0"`, `engines`, workspace scripts
  (`dev`, `build`, `lint`, `typecheck`, `test`, `test:int`, `db:*`).
- `pnpm-workspace.yaml`, `.npmrc` (`save-exact=true`, `engine-strict=true`).
- `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `module/moduleResolution: nodenext`, `verbatimModuleSyntax`.
- ESLint (flat config + typescript-eslint) and Prettier. Includes a lint rule banning `console.*` in server code, so everything goes through the redacting logger.
- `.env.example` documents every variable. Real `.env` files are git-ignored.

✅ Check: `pnpm install --frozen-lockfile`, `pnpm lint` and `pnpm typecheck` succeed on the empty workspace with the pinned versions.

### 1.2 Local infrastructure
- `docker/docker-compose.yml`: Postgres and Redis (image tags pinned to the same majors as Railway's managed services), with healthchecks and named volumes.
- Redis runs with **`maxmemory-policy noeviction`**. BullMQ requires it: an evicting Redis can silently drop queued jobs.

✅ Check: `docker compose up -d` → both containers report healthy.

### 1.3 Config, logging, errors (`packages/core/src/config`)
- **Env validation with Zod**, one schema per process (api, worker) built from shared pieces. A failure exits with
  the *names* of the bad variables, never their values. Production guards: `COOKIE_SECURE` must be true and
  `APP_ORIGIN` must be `https://`.
- **Logger:** pino, with redaction paths for `authorization`, `cookie`, `set-cookie`, `*.token`, `*Token*`, `subject`,
  `snippet`, `body`, `email` content fields. Request id on every line.
- **Errors:** an `AppError(code, httpStatus, message)` hierarchy matching the API error codes (§11).

✅ Check (unit tests): bad env is rejected, and the production guards fire. A logger test feeds a fixture containing a token,
a cookie and an email subject, and asserts none of them appear in the output.

### 1.4 Database (`packages/db`)
- Prisma **7.10.1** (stable; npm's `latest` tag currently points at an 8.0 release candidate), `prisma.config.ts`,
  driver adapter `@prisma/adapter-pg`, a single client per process, clean disconnect on shutdown.
- First migration (`0001_init`) generated from the approved schema.

✅ Check: the migration applies to an empty database. `prisma migrate diff` between the migrations and the schema shows **no drift**, and CI runs the same check.

### 1.5 Shared contracts (`packages/shared`)
- Zod versions of the enums the web app needs (status, category, …), the error envelope and the pagination envelope.
- **Drift test:** the shared enum values must equal the Prisma enum values, so the browser-safe copy can't silently diverge.

✅ Check: unit tests pass, and `apps/web` can import `@peepo/shared` without pulling in any server dependency (checked by the build).

### 1.6 API (`apps/api`)
- Express 5. Middleware order: request id → pino-http → helmet → JSON body limit (100 kb) → **Origin check** for
  non-GET `/api/v1/*` → routes → 404 → central error handler (error envelope; stack traces never sent to clients).
- **No CORS middleware** (D2). `trust proxy` set from `TRUST_PROXY_HOPS` (an integer, never `true`).
- `sessionCookieOptions(env)`: a pure function that builds the D2 cookie settings (`__Host-` prefix, flags). It's built and tested here
  and used by Phase 2.
- Routes: `GET /health/live`, `GET /health/ready` (DB `SELECT 1` + Redis `PING`, each with a timeout → 200/503, no
  internal details), and `GET /api/v1/meta` → `{ version, commit }` (used to prove the Vercel proxy path works).
- Graceful shutdown on SIGTERM: stop accepting connections, finish in-flight requests (timeout), then close DB and Redis.

✅ Check (Supertest, against real Postgres/Redis):
- ready returns 200, and 503 when Redis is stopped;
- an unknown route returns the 404 envelope;
- a thrown error returns the 500 envelope with no stack trace;
- a POST with a foreign or missing Origin returns 403;
- responses carry **no** `Access-Control-*` headers and do carry the helmet headers;
- the cookie options match the D2 table for production and dev.

### 1.7 Worker (`apps/worker`)
- BullMQ with ioredis (`maxRetriesPerRequest: null`, as BullMQ requires); a central queue-name registry; Zod-validated job payloads.
- One **real** job, which proves the scheduling, processing and shutdown path end to end: `cleanup` (daily, repeatable).
  It deletes expired sessions. The IGNORED-email retention rule is added to it in Phase 3, when those rows start to exist.
- Graceful shutdown: `worker.close()` lets the active job finish before exit.

✅ Check (integration test): insert an expired and a live session, run the job → only the expired one is deleted.
Running it twice gives the same result (idempotent).

### 1.8 Web (`apps/web`)
- Next.js **16** (App Router), React 19, Tailwind 4, shadcn/ui initialized, TanStack Query provider.
- `next.config.ts` rewrite: `/api/:path*` → `${API_ORIGIN}/api/:path*` (D2), plus baseline security headers
  (CSP, `frame-ancestors 'none'`, `Referrer-Policy`, `X-Content-Type-Options`).
- A minimal landing page plus a `/status` page that calls `/api/v1/meta` **through the rewrite**. It is real
  diagnostics and doubles as the proxy smoke test.

✅ Check: `pnpm --filter web build` succeeds. In dev, `/status` shows the API version through the proxy.

### 1.9 Docker images
- One multi-stage Dockerfile with `api` and `worker` targets. The base is `node:24.24.0-bookworm-slim`.
  `pnpm deploy --prod` produces a pruned runtime, the container runs as a non-root user, and `prisma generate` runs at build time.
- **Migrations run as a Railway pre-deploy command** (`prisma migrate deploy`), not at app startup. Several replicas starting together must not race to migrate.

✅ Check: both images build. Started against the compose services, `/health/ready` returns 200 and the worker logs a clean start and a clean SIGTERM shutdown.

### 1.10 CI (GitHub Actions)
Jobs on every push/PR:
- install (`--frozen-lockfile`, versions from `.node-version` and `packageManager`);
- lint, typecheck, unit tests;
- integration tests against Postgres and Redis service containers;
- `migrate deploy` + drift check;
- Docker build of both targets;
- `pnpm audit --prod --audit-level=high`;
- **gitleaks** secret scan (an added tool, justified by CASA readiness, D3).

✅ Check: the pipeline is green on the Phase 1 branch.

### 1.11 Staging smoke test (**needs your Vercel + Railway access**)
Deploy the web app to a Vercel preview and the api and worker to a Railway staging environment, then check the three D2 assumptions
that can only be checked for real:
1. Vercel's rewrite forwards `Origin` and passes `Set-Cookie` back unchanged.
2. The actual `X-Forwarded-For` hop count, so `TRUST_PROXY_HOPS` is set correctly.
3. pnpm 12.29.0 builds on Vercel. If not, fall back to the newest pnpm 11 pin and record the change in D4.

If access isn't available yet, this step moves to the start of Phase 2. Nothing before it depends on it.

## Phase 1 environment variables

| Variable | Used by | Notes |
|---|---|---|
| `NODE_ENV` | all | `development` \| `test` \| `production` |
| `LOG_LEVEL` | api, worker | default `info` |
| `DATABASE_URL` | api, worker, migrations | |
| `REDIS_URL` | api, worker | |
| `APP_ORIGIN` | api | e.g. `http://localhost:3000`; must be https in production |
| `PORT` | api | Railway injects it |
| `TRUST_PROXY_HOPS` | api | integer, from step 1.11 |
| `COOKIE_SECURE` | api | must be `true` in production |
| ~~`INTERNAL_API_TOKEN`~~ | — | deferred to Phase 3, when the first `/internal/*` route exists (deviation 3) |
| `API_ORIGIN` | web (server-side only) | rewrite target; never exposed to the browser. Must be `https://` unless it is a loopback host |
| `GIT_COMMIT` | api, worker | optional; set by the Docker build arg; reported by `/api/v1/meta` |
| `TEST_DATABASE_URL`, `TEST_REDIS_URL` | integration tests | separate database and Redis DB; tests fail (never skip) when unset |
| `CHECKPOINT_DISABLE`, `PRISMA_HIDE_UPDATE_MESSAGE` | tooling | stop the Prisma CLI's update checks and telemetry |

Later phases add their own variables (Google OAuth, Pub/Sub, encryption keys, OpenAI, `BACKFILL_DAYS`) when they first use them.

## Expected tree at the end of Phase 1

```
peepo/
├── .github/      workflows/ci.yml  dependabot.yml  rulesets/main.json
├── .node-version  package.json  pnpm-workspace.yaml  pnpm-lock.yaml   (no .npmrc: deviation 1)
├── tsconfig.base.json  eslint.config.js  .prettierrc.json  .env.example  .dockerignore  README.md
├── apps/
│   ├── api/      src/{main.ts, app.ts, server.ts, redis.ts, middleware/, routes/health.ts, routes/meta.ts}  test/
│   ├── worker/   src/{main.ts, runtime.ts, queues.ts, jobs/cleanup.ts}  test/
│   └── web/      app/{layout.tsx, providers.tsx, page.tsx, status/}  components/ui/  lib/  config/  next.config.ts  test/
├── packages/
│   ├── core/     src/config/{env.ts, logger.ts, errors.ts, cookies.ts}  src/runtime/shutdown.ts  test/
│   ├── db/       prisma/{schema.prisma, migrations/}  prisma.config.ts  src/client.ts  test/
│   ├── shared/   src/{enums.ts, api.ts}  test/
│   └── testkit/  src/index.ts   (test-only helpers; deviation 12)
├── docker/       Dockerfile  docker-compose.yml  postgres-init/
├── scripts/      bundle.mjs   (esbuild; deviation 4)
└── docs/         ARCHITECTURE.md  phases/PHASE-1.md  google-oauth-testing-mode.md  github-setup.md
```

## Acceptance criteria (definition of done)

1. `pnpm install && docker compose up -d && pnpm db:migrate && pnpm dev` starts web, api and worker locally from a clean clone, following the README.
2. Lint, typecheck, unit and integration tests are green locally and in CI.
3. The checks for steps 1.1 to 1.10 all pass. Step 1.11 passes, or is explicitly deferred to Phase 2.
4. No secret, token or email-like content appears in any log output from the test suite (asserted by the logger test).
5. Every tool beyond the brief's stack is listed with a reason in ARCHITECTURE.md §14.

## Small decisions made in this plan (change any before approving)

| Decision | Alternative | Reason |
|---|---|---|
| GitHub Actions for CI | GitLab CI, other | Most common, and integrates with Vercel and Railway. **Tell me if your code lives somewhere else** |
| ESLint + Prettier | Biome | Next.js and typescript-eslint support is mature; Biome's type-aware rules are thinner |
| ESM throughout | CommonJS | Prisma 7, Express 5 and the modern toolchain are all ESM-first |
| Vitest with real Postgres/Redis for integration tests | Mocked DB / Testcontainers | Mocks can't catch constraint or transaction bugs, which are where idempotency lives. Compose and CI service containers avoid another dependency |
| Migrations as a pre-deploy step | Migrate on boot | No races between replicas, and a failed migration blocks the deploy instead of crash-looping it |
| Zustand deferred to Phase 6 | Install now | Don't add a dependency before it has a use |

## Deviations from the approved plan

Recorded as they were made. None changes an architectural decision in ARCHITECTURE.md §19.

| # | Plan said | What was done | Why |
|---|---|---|---|
| 1 | `.npmrc` with `save-exact`, `engine-strict` | Settings live in `pnpm-workspace.yaml` (`saveExact`, `engineStrict`, `allowBuilds`); no `.npmrc` | pnpm 12 ignores these keys in `.npmrc`, so they were silently not applied |
| 2 | `corepack enable` | No Corepack. pnpm is installed globally (12.29.0, the `packageManager` pin); `devEngines.runtime` makes pnpm download and use Node 24.24.0 for every script | The machine's system Node is 24.12.0 and root-owned. `devEngines` pins Node per project without touching it. CI uses `setup-node` with `.node-version`; Docker uses `node:24.24.0` |
| 3 | `INTERNAL_API_TOKEN` (optional) | Not added | No `/internal/*` route exists in Phase 1. Added in Phase 3 with the first internal endpoint, so the variable never exists unused |
| 4 | Build tool not specified | **esbuild** bundles api and worker (`scripts/bundle.mjs`); added to ARCHITECTURE.md §14 | Workspace packages ship TypeScript source; bundling them gives one runnable file per app. The script fails the build if the bundle needs a package the app does not declare (pnpm's strict layout would otherwise crash the container at runtime) |
| 5 | Migration named `0001_init` | `20261211000000_init` | Prisma's own timestamp convention, which keeps ordering correct when migrations are created by `prisma migrate dev` |
| 6 | Step 1.2: `docker compose up`, both healthy | **Mac-native** Postgres 17.10 and Redis 8.12.2 (Homebrew, `maxmemory-policy noeviction`) for local work. `docker/docker-compose.yml` exists (same image versions) and is exercised by CI | Docker Desktop was unreliable on this machine (memory and disk pressure). The compose file is verified in CI rather than locally |
| 7 | Step 1.9 check: images built and started locally | Image build, compose start-up, migrate, `/health/ready` and clean SIGTERM are checked in the **CI `docker` job**. Locally, the exact `pnpm deploy` trees that the images copy were run with Node 24.24.0: migrations applied to an empty database, api ready 200, worker started, both exited 0 on SIGTERM | Same reason as 6 |
| 8 | Step 1.11 (staging smoke test) in Phase 1 | Moved to the **start of Phase 2** | No Vercel/Railway access yet; the plan allowed this |
| 9 | TypeScript 7 to be re-evaluated after Phase 1 | Stays on **6.0.3** | typescript-eslint 8.75 and Next.js tooling peer `typescript <6.1` |
| 10 | ESLint config not detailed | ESLint **10** everywhere. The web app uses `@next/eslint-plugin-next` (recommended + core-web-vitals) and `eslint-plugin-react-hooks` directly instead of `eslint-config-next` | `eslint-config-next` 16.5.1 bundles `eslint-plugin-react`, `jsx-a11y` and `import`, which do not support ESLint 10; ESLint 9 is end-of-life. Consequence: no JSX accessibility lint for now (see outstanding issues) |
| 11 | Error codes per ARCHITECTURE.md §11 | Added `FORBIDDEN` (403), `PAYLOAD_TOO_LARGE` (413), `SERVICE_UNAVAILABLE` (503); §11 updated | Needed by the Origin check, the body limit and readiness |
| 12 | Not in plan | `packages/testkit`: shared test helpers (captured logger, integration env, child-process runner, TCP proxy) | Avoids copying the same helpers into every app's tests. Dev dependency only |
| 13 | Not in plan | `toLoggableError()` in core; all error logging goes through it | Postgres errors carry row values in `detail` and Prisma validation errors print query arguments, which key-based redaction cannot catch |
| 14 | `GET /api/v1/meta` → `{ version, commit }` | `{ service: "api", version, commit }` | `service` lets the status page confirm it reached the API and not some other server behind the rewrite |
| 15 | Not in plan | pnpm override `@prisma/config>effect` → 3.22.6 | `pnpm audit --prod --audit-level=high` found GHSA-7589-6fvf-x4pw in `effect@3.20.0`, pinned by Prisma 7.10.1. Patched release, same major. Remove when Prisma updates its pin |
| 16 | Not in plan | `prisma generate` runs from the **root** `postinstall`; apps declare `@peepo/*` as devDependencies (bundled at build time), except the api, which keeps `@peepo/db` for migrations | Keeps unused TypeScript source out of the images and keeps the generator out of production installs |
| 17 | Not in plan | Next.js telemetry disabled in the web scripts (`NEXT_TELEMETRY_DISABLED=1`), like Prisma's | No tool should report usage from a product built around private data without a decision to allow it |

## Results (2026-12-15, local, after a fresh `pnpm install --frozen-lockfile`)

| Step | Check | Result |
|---|---|---|
| 1.1 | frozen install, lint, format, typecheck | pass (pinned Node 24.24.0, pnpm 12.29.0, TS 6.0.3) |
| 1.2 | services healthy | Postgres 17.10 accepting connections; Redis 8.12.2 PONG, `maxmemory-policy noeviction`, loopback only |
| 1.3 | env, production guards, logger redaction | core: 27 tests pass |
| 1.4 | migration on empty DB, no drift | applied to `peepo` and `peepo_test`; `pnpm db:drift` clean, and fails when a column is added by hand |
| 1.5 | shared contracts, enum drift, web imports shared only | shared 4 + db 14 tests pass; the web bundle contains no server code (checked); lint rules forbid server imports in web and Node imports in shared |
| 1.6 | API checks | api: 27 unit + 6 integration tests pass (readiness 200/503 with Redis dropped mid-run, 404/500 envelopes, Origin 403, no CORS headers, helmet headers, D2 cookie serialization, process start + SIGTERM exit 0) |
| 1.7 | cleanup job, idempotent | worker: 5 unit + 8 integration tests pass (expired-only delete, twice → same result, schedule upserted once, bad payload fails without retries, active job finishes before shutdown) |
| 1.8 | web build; /status via proxy | `next build` passes; headless Chrome shows "Connected, 0.1.0" on /status through the rewrite; Origin is forwarded by the rewrite (403/404 as expected) |
| 1.9 | images | deploy trees verified locally (deviation 7); image build pending first CI run |
| 1.10 | CI green | workflow written, all its commands pass locally; first GitHub run pending the push |

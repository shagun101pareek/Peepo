# Peepo: Architecture & Technical Specification

> Status: **Phase 0 approved; baseline decisions recorded in [§19](#19-agreed-baseline-decision-log)** (2026-12-11).
> The product brief remains the source of truth for *what* to build. This document is the agreed baseline for *how*.
> Changing a decision in §19 means editing it there, with the date and the reason.
> Implemented so far: Phase 1 (foundation), Phase 2 (Google sign-in and Gmail connect), Phase 3A (historical Gmail import), Phase 3B (watch, Pub/Sub webhook, and live history sync), Phase 4 M1 (in-memory Gmail content retrieval), and Phase 4 M2 (extraction schemas, grounding and date validation), and Phase 4 M3 (AI client and provider integration).
> See [phases/PHASE-1.md](phases/PHASE-1.md), [phases/PHASE-2.md](phases/PHASE-2.md), [phases/PHASE-3A.md](phases/PHASE-3A.md), [phases/PHASE-3B.md](phases/PHASE-3B.md), and [phases/PHASE-4.md](phases/PHASE-4.md).
> Phase plans: [docs/phases/](phases/).

Contents
0. [Requirements review: gaps, ambiguities, challenges](#0-requirements-review-gaps-ambiguities-challenges)
1. [Project structure](#1-project-structure)
2. [Runtime components](#2-runtime-components)
3. [Authentication & authorization](#3-authentication--authorization)
4. [Data model](#4-data-model)
5. [Email-processing pipeline](#5-email-processing-pipeline)
6. [AI classification & extraction](#6-ai-classification--extraction)
7. [Application matching engine](#7-application-matching-engine)
8. [Status derivation](#8-status-derivation)
9. [Follow-ups](#9-follow-ups)
10. [Analytics definitions](#10-analytics-definitions)
11. [API contracts](#11-api-contracts)
12. [Edge cases → where they are handled](#12-edge-cases--where-they-are-handled)
13. [Security & reliability checklist](#13-security--reliability-checklist)
14. [Additional technologies (and why)](#14-additional-technologies-and-why)
15. [Delivery phases](#15-delivery-phases)
16. [Open decisions](#16-open-decisions)
17. [Key decisions & trade-offs](#17-key-decisions--trade-offs)
18. [Scale envelope](#18-scale-envelope)
19. [Agreed baseline (decision log)](#19-agreed-baseline-decision-log)

---

## 0. Requirements review: gaps, ambiguities, challenges

The brief stays the source of truth. This section lists where it is silent or ambiguous, and the
interpretation this design uses. The interpretations were approved on 2026-12-11 (§19).

### 0.1 Gaps (the brief doesn't say)
| # | Gap | Proposed v1 interpretation |
|---|---|---|
| G1 | **Historical import.** Without one, the dashboard is empty on day 1, which breaks the "watch it appear" experience | Backfill the last **60 days** (configurable) on connect, recruitment-first (§5.1, D1) |
| G2 | **Sent mail.** The user's own emails (applying by email, replying to a recruiter, sending a follow-up) would help edge cases 8 and "follow-up completed" | **Excluded in v1**: inbound only. Halves the volume and the privacy surface. Revisit in v2 |
| G3 | **Calendar invites.** Many interview invitations are `.ics` attachments or `text/calendar` parts; the text body often has no time | Parse the `text/calendar` part (start, end, timezone, location/meeting link) and pass it to extraction as structured context. Ignore other attachments (PDF offer letters) |
| G4 | **Who wins: user edits or later emails?** If the user renames a role, a later email must not overwrite it | Email extraction **only fills fields that are null**. It never overwrites a non-null descriptive field. User edits always win |
| G5 | **"Next action" column.** Nobody defines how it's generated | Rule-based, from the latest event: assessment deadline → "Complete assessment by …", upcoming interview → "Interview on …", due reminder → "Follow up". Not AI-generated |
| G6 | **Where recruiter outreach goes**, given it must not create applications | An "Other recruitment emails" inbox, with one-click convert to an application (§4) |
| G7 | **Number of mailboxes per user** | **One Gmail mailbox per user in v1** (D5). Enforced by one constant in code; schema and API are already collections (§19 D5) |
| G8 | **Language** | English is the tuned and evaluated language. Other languages pass through the same prompt but are not measured in the eval set |
| G9 | **Data retention & deletion** (GDPR-style) | No bodies stored; full account deletion; disconnect with optional purge (§3) |
| G10 | **Billing / plans** | Out of scope for v1. Nothing in the design blocks adding it (per-user AI usage can be counted from EmailMessage rows) |
| G11 | **Reprocessing after a prompt or model improves** | Possible without storing bodies: re-fetch from Gmail by message id. `promptVersion` on each row tells you what is stale |

### 0.2 Ambiguities
| # | Ambiguity | Resolution |
|---|---|---|
| A1 | ASSESSMENT_COMPLETED / INTERVIEW_COMPLETED have no matching status | Map to **Under Review** (the company owes the next move) — §8 |
| A2 | "Hired" and "Offer accepted" usually come from the **user's** reply, which we don't read (G2) | Hired is mostly set manually; it's auto-derived only if the company sends an acceptance or onboarding email |
| A3 | "Response rate": does an automatic "we received your application" count? | **No**. Only company-initiated events after applying count — §10 |
| A4 | "Rejection rate": out of all applications, or out of those that got a response? | Out of applications that got any response. Shown together with the absolute count — §10 |
| A5 | "Application date" when the first email is an interview invite | Extracted date if stated, else the earliest event date, marked as estimated in the UI |
| A6 | Job-board confirmations ("Your application was sent to Acme", from LinkedIn) vs. job-board alerts | Confirmation = real application, with the company taken from the body (never from the job board). Alert = NOT_RELEVANT. The labeled eval set must contain both |
| A7 | "Updates automatically": realtime push or periodic? | Periodic refetch (≤30s) in v1 — see §17 |

### 0.3 Hard architectural challenges (ranked by risk)
1. **Google restricted-scope verification** (business risk, not code). Without CASA, the product can't go beyond 100 users. This shapes the launch timeline more than any engineering choice.
2. **Matching accuracy.** A wrong merge corrupts the timeline and the analytics. The answer is conservative deterministic rules, a review queue, and reversible corrections (§7).
3. **Classification precision on lookalike emails** (job alerts vs. confirmations). The answer is a labeled eval set before tuning, plus a creation guard that blocks weak evidence (§6).
4. **Exactly-once outcomes from at-least-once delivery** (Pub/Sub, BullMQ and Gmail all redeliver). The answer is database uniqueness constraints as the real idempotency layer (§17).
5. **AI cost per user.** Most inbox mail is irrelevant. A rule prefilter plus a cheap triage model keeps the expensive extraction call to a small fraction of emails (§18).

## 1. Project structure

A pnpm-workspace monorepo. There are three deployables and three shared packages. Domain logic lives in a
package, not in Express handlers or workers, so it can be unit-tested without HTTP, Redis or Gmail.

```
peepo/
├── apps/
│   ├── web/                 Next.js 16 (App Router), React 19, Tailwind, shadcn/ui, TanStack Query, Zustand
│   ├── api/                 Express REST API + Pub/Sub push webhook          → Railway service
│   └── worker/              BullMQ workers + repeatable (cron) jobs         → Railway service
├── packages/
│   ├── db/                  Prisma schema, migrations, generated client, scoped repositories
│   ├── shared/              Zod schemas & TS types shared by web/api/worker (API contracts, enums, ExtractionV1)
│   ├── testkit/             test-only helpers shared by the apps' test suites (never a production dependency)
│   └── core/                Domain logic, framework-free:
│       ├── mail/            provider-neutral mailbox types + sync orchestration
│       │   └── gmail/       Gmail adapter: OAuth tokens, watch, history sync, MIME → text
│       ├── ai/              prompts, OpenAI calls, validation, grounding checks
│       ├── matching/        matching engine (pure functions + a thin DB adapter)
│       ├── status/          status derivation (pure)
│       ├── crypto/          AES-256-GCM token encryption with key versioning
│       └── config/          env validation (Zod), logger with redaction, error types
├── docker/                  Dockerfile (api & worker targets); docker-compose.yml for local Postgres + Redis
├── scripts/                 bundle.mjs (esbuild bundling of api & worker)
└── docs/
```

Rules:
- `apps/*` depend on `packages/*`, never on each other. `web` imports only `packages/shared`, so no server code reaches the browser.
- `api` and `worker` are separate processes from the same codebase. The webhook must reply fast, and workers scale on their own.
- Zustand holds UI state only (filters, panel open/closed). Server state belongs to TanStack Query alone.

## 2. Runtime components

The twelve logical components from the brief map to code like this:

| Logical component | Lives in |
|---|---|
| Frontend dashboard | `apps/web` |
| Authentication service | `apps/api` routes `/auth/*` + `core/crypto` |
| Gmail integration service | `core/mail/gmail` (used by api for connect/disconnect, by worker for sync) |
| Notification webhook | `apps/api` route `POST /webhooks/gmail` |
| Email processing worker | `apps/worker` queue `email-process` |
| AI classification/extraction | `core/ai` |
| Matching engine | `core/matching` |
| Application management | `apps/api` routes + `packages/db` repositories |
| Follow-up & reminders | `apps/worker` repeatable job `follow-ups` + api routes |
| Analytics | `apps/api` routes, SQL over deduplicated applications |
| PostgreSQL | Railway Postgres |
| Redis queue | Railway Redis (BullMQ) |

```
Gmail ──watch──▶ Pub/Sub topic ──push(OIDC)──▶ api: POST /webhooks/gmail
                                                    │ verify JWT, set syncRequestedAt
                                                    ▼
                                          BullMQ  mailbox-sync  (deduped per mailbox)
                                                    │ history.list since checkpoint
                                                    ▼
                                  EmailMessage rows (PENDING) ──▶ BullMQ email-process (jobId = row id)
                                                                         │
   messages.get(metadata) ─▶ prefilter ─▶ triage ─▶ messages.get(full) ─▶ extract ─▶ Zod + grounding
                                                                         │
                                                             matching engine ─▶ Postgres txn
                                                                         │
                                                             web polls / TanStack Query refetch
```

**Queues** (BullMQ, one Redis):

| Queue | Job id (dedupe key) | Concurrency | Purpose |
|---|---|---|---|
| `mailbox-sync` | `sync:<mailboxId>` | 5 | history.list → enqueue messages |
| `email-process` | `email:<emailMessageId>` | 10, rate-limited | fetch → classify → extract → match. **Priority:** live = 1, backfill pass A = 5, pass B = 10 |
| `mailbox-backfill` | `backfill:<mailboxId>:<pass>` | 2 | initial import / full resync |
| `watch-renew` | repeatable, daily | 1 | renew Gmail watches that expire within 48h |
| `sync-sweep` | repeatable, every 15 min | 1 | safety net: enqueue sync for mailboxes whose `syncRequestedAt > syncStartedAt` or whose `lastSyncedAt` is stale |
| `follow-ups` | repeatable, hourly | 1 | create/un-snooze reminders |
| `cleanup` | repeatable, daily | 1 | delete IGNORED EmailMessage rows > 30 days, expired sessions |

The dashboard updates by refetching. TanStack Query refetches on focus and on an interval
(30s on the overview page). Realtime push (SSE/WebSocket) is deliberately out of v1. It adds
infrastructure, and email latency is already seconds to minutes.

## 3. Authentication & authorization

### Two separate Google consents
1. **Sign in** with `openid email profile`. This creates the user and a session and has nothing to do with the mailbox.
2. **Connect Gmail** is a second, incremental consent for `https://www.googleapis.com/auth/gmail.readonly`,
   with `access_type=offline`, `prompt=consent` and `include_granted_scopes=true`.

The two are kept apart so a user can disconnect Gmail without deleting the account, more providers can be added later,
and the restricted scope is only requested once the user has opted in.

### Gmail scope analysis (checked 2026-12-11, decision D3)

| Scope | Google classification | Use |
|---|---|---|
| `openid email profile` | Non-sensitive | Sign-in only |
| `gmail.readonly` | **Restricted** | **Chosen.** Smallest scope that can read bodies and run search queries |
| `gmail.metadata` | **Restricted** too | Rejected: headers only, no `q` search, and it goes through the *same* restricted review, so it saves nothing |
| `gmail.modify`, `https://mail.google.com/` | Restricted | Rejected: write access we don't need |
| `gmail.send` | Sensitive | Not requested. v1 never sends email |

There is **no non-restricted path** to reading email content, so restricted-scope verification is unavoidable.
What it requires, and what it means for engineering **from day one**:
1. **Brand / consent-screen verification:** a verified domain, homepage, privacy policy and terms on that domain.
2. **Restricted-scope review:** a written justification for each scope and a demo video showing how the data is used.
3. **Security assessment (CASA):** required because restricted data reaches our servers. It is **annual**, based on OWASP ASVS, and initiated by Google's Trust & Safety team at the end of the review.
   So we build to ASVS-style controls from Phase 1: dependency and secret scanning in CI, security headers, encrypted secrets, access control tests, no human access to email content in internal tooling, and logs without user data.
4. **Google API Services User Data Policy, "Limited Use":** Gmail data may only power user-facing features. No ads, no selling.
   Humans may not read it without the user's consent (or for security/legal reasons). Transfer to a third party (OpenAI) is allowed only to provide the feature and must be disclosed.
   It must not be used to train generalized AI/ML models. We don't train, and OpenAI API data is not used for training by default; we document and re-verify this in the privacy policy before launch.
5. **Before verification:** the OAuth app runs in *Testing* status, capped at 100 named test users with an "unverified app" warning.
   In Testing status, refresh tokens for these scopes **expire after 7 days**, so beta users must reconnect weekly. The `REAUTH_REQUIRED` flow (below) handles this gracefully and must exist from Phase 2.

### OAuth flow (both consents)
- `GET /auth/google/start` creates `state` and a PKCE `code_verifier` and stores them in a short-lived (10 min), signed,
  httpOnly cookie. Then it redirects to Google.
- The callback checks `state`, exchanges the code on the server, and verifies the ID token (aud, iss, exp).
- The refresh token is encrypted with AES-256-GCM. The key comes from env (`TOKEN_ENC_KEY_V1`) and the key version is stored on the row for rotation. `TOKEN_ENC_KEY_V2` and `TOKEN_ENC_CURRENT_VERSION` are the rotation slot: new ciphertext uses the current version, and each row keeps decrypting with the version it was written under.
  Tokens never go to the browser and never appear in logs.

### Same-origin topology (decision D2)
```
Browser ──https──▶ app.<domain>  (Vercel)
                     ├─ /*        Next.js pages
                     └─ /api/*  ──rewrite──▶ Railway API (public Railway domain, HTTPS)
Google Pub/Sub ─────────────────────────────▶ Railway API  POST /webhooks/gmail   (direct, OIDC-authenticated)
Ops (internal) ─────────────────────────────▶ Railway API  /internal/*            (bearer token, disabled if unset)
Worker ── Postgres + Redis over Railway private network (never calls the API over HTTP)
```
- **OAuth redirect URIs are registered on the app origin** (`https://app.<domain>/api/v1/auth/google/callback`, likewise for the mailbox callback).
  The callback passes through the proxy, so the `Set-Cookie` lands on the app origin.
- **The direct Railway URL stays reachable** for the webhook, health checks and internal ops. Browser traffic is useless there,
  because the session cookie is bound to the app origin and is never sent to Railway's domain.
- **Long work never runs in a request** (it goes to queues), so Vercel's proxy timeouts don't matter.

### Sessions & cookies
| Setting | Production | Local dev (http://localhost) | Why |
|---|---|---|---|
| Name | `__Host-peepo_session` | `peepo_session` | The `__Host-` prefix forces `Secure`, `Path=/` and no `Domain`, so the cookie is bound to exactly the app origin and no sibling subdomain can set or override it |
| `HttpOnly` | yes | yes | JS can never read the session |
| `Secure` | yes | no (`COOKIE_SECURE=false`) | Plain http in dev only; env validation refuses `false` when `NODE_ENV=production` |
| `SameSite` | `Lax` | `Lax` | `Strict` would drop cookies on the top-level redirect back from Google, breaking OAuth. `Lax` still blocks cross-site POSTs |
| `Max-Age` | 30 days, sliding | same | |
| OAuth state cookie | `__Host-peepo_oauth`, 10 min, signed | `peepo_oauth` | Holds `state` + PKCE verifier |

- The cookie holds a random 32-byte token. Only `sha256(token)` is stored in `Session`. Logout and account deletion delete the row. No JWTs: sessions must be revocable.
- **CORS: none.** The API sends no `Access-Control-*` headers, so browsers block any cross-origin script call. There is no allow-list to maintain or misconfigure.
- **CSRF:** `SameSite=Lax`, plus every non-GET `/api/v1/*` request must carry `Origin == APP_ORIGIN`. A missing or foreign Origin gets 403.
- **`trust proxy`:** set to the exact hop count of Vercel → Railway edge → app, measured in Phase 1 (not `true`, which would let clients spoof `X-Forwarded-For`).
  It only matters for IP-based rate limiting.

### Authorization (tenant isolation)
- Middleware puts `req.userId` on every authenticated request.
- Repositories in `packages/db` take `userId` as a **required first argument** and always filter on it.
  Lookups by id use `findFirst({ where: { id, userId } })`. A miss returns **404, not 403**, so existence is not leaked.
- Every owned table stores `userId` directly, so no query has to rely on a join for scoping.
- An integration test suite creates two users and asserts that every endpoint returns 404 for the other user's ids.
- (Later, optional) Postgres row-level security as defense in depth.

### Disconnect & revocation
`DELETE /mailboxes/:id`: `users.stop` (stop the watch), revoke the token at Google, null the token columns,
set status `DISCONNECTED`, and drain that mailbox's queued jobs (workers also check status before doing anything).
Query `?purge=true` also deletes the mailbox's EmailMessages. Applications stay unless the user deletes them.
If Google returns `invalid_grant` at any point, the mailbox goes to `REAUTH_REQUIRED` and the UI shows a reconnect banner.

## 4. Data model

Full schema: [schema.prisma](../packages/db/prisma/schema.prisma). Relationships:

```
User 1─* Session
User 1─* MailboxConnection 1─* EmailMessage 1─0..1 ApplicationEvent
                                            1─0..1 MatchReview
User 1─* Application 1─* ApplicationEvent
                     1─* ApplicationContact (recruiters)
                     1─* Note
                     1─* FollowUpReminder
Application *─0..1 Application   (mergedInto)
```

Key decisions:
- **EmailMessage is the idempotency anchor.** `UNIQUE(mailboxId, providerMessageId)` means a duplicate
  notification, sync or retry can never create a second row. Every pipeline step reads the row's `status` first.
- **One email → at most one event.** `ApplicationEvent.emailMessageId` is `UNIQUE`, so re-running attach is a no-op.
- **Events are append-only.** Content is never updated. Fixing a wrong match moves the event
  (`applicationId` changes) and records an `EMAIL_REASSIGNED` event on both applications. Undo is `voidedAt`, never delete.
- **Application holds derived/cached columns** (`status`, `appliedAt`, `firstResponseAt`, `lastActivityAt`,
  `reachedInterview`, `reachedOffer`). They are recomputed from events **in the same transaction** as any event change,
  which keeps list queries and analytics simple and fast.
- **No email bodies are stored.** Only subject, sender, snippet, and the validated extraction JSON. The UI links to Gmail for the full message.
  For **IGNORED** emails even subject, sender and snippet are cleared: only ids and status remain.
- **Provider-neutral naming** (`providerMessageId`, `syncCursor`, `subscriptionExpiresAt`) lets Outlook or IMAP be added as a new adapter, not a schema restructure (D5).
- **Recruiter outreach and other unattached recruitment emails** stay as EmailMessage rows (category set, no event).
  They appear in an "Other recruitment emails" inbox, and the user can turn one into an application.
- **Merged applications** keep their row with `mergedIntoId` set and are excluded from lists and analytics. That keeps the merge reversible and deduplicates the metrics.

## 5. Email-processing pipeline

### 5.1 Connect & initial import (decision D1)
1. After Gmail consent: `users.getProfile` → store `historyId` as `syncCursor` **before** importing.
   Everything after that point arrives through history, so nothing slips between the import and live sync.
2. `users.watch({ topicName, labelIds: [] })` covers all mail, because filters may archive ATS emails. Store `expiration` → `subscriptionExpiresAt`.
3. Backfill window = `BACKFILL_DAYS` env (**default 60**, allowed 30 / 60 / 90), copied onto the mailbox as `backfillDays`.
   The user can re-import with a different window later. The import runs in **two passes, recruitment-first**:

| Pass | Gmail query (base: `after:<date> -in:chats -in:spam -in:trash -in:drafts -in:sent`) | Job priority | Purpose |
|---|---|---|---|
| **A** (high-signal) | base + `{from:(<ATS domains>) subject:(application OR applying OR interview OR assessment OR offer OR candidate OR position OR "next steps")}` | 5 | Recruitment emails show up within minutes of connecting |
| **B** (completeness) | base only | 10 | Catches recruitment emails with unusual wording. Pass A ids already exist, so the unique constraint absorbs them |

   - **No content is downloaded by listing.** `messages.list` returns ids only. Each email job starts with a **metadata-only** fetch
     (headers + snippet) and fetches the full body only when triage says it may be recruitment (§5.4).
   - Pass B is the onboarding cost: about 60 days of inbox through the cheap triage step (roughly 3–6k emails for a typical user).
     `BACKFILL_MODE=priority` skips pass B if cost ever needs cutting. That trades recall for cost, and the eval set (§6.4) quantifies the loss.
   - Live-sync jobs (priority 1) always go ahead of backfill, so new mail isn't delayed by an import.
   - `backfillCompletedAt` is set when both passes are fully enqueued and drained. The UI shows import progress.

### 5.2 Notification webhook (`POST /webhooks/gmail`)
- Verify the Pub/Sub **OIDC bearer token**: signature, `aud` = webhook URL, `email` = the configured push service account.
  On failure return 401.
- Decode `{ emailAddress, historyId }`. Treat it **only as a signal**: no message data is trusted from it.
- Find the mailbox by `(GMAIL, lower(emailAddress))`. If it is unknown or not ACTIVE, return 204 and drop it (acknowledge so Pub/Sub stops retrying).
- `UPDATE … SET syncRequestedAt = now()`. The notification's historyId is not stored: the stored cursor is the only truth.
- `queue.add('sync', { mailboxId }, { jobId: 'sync:'+mailboxId })`. The duplicate job id makes it a no-op while one is pending.
- Return **204 within milliseconds**. Pub/Sub redelivers anything not acknowledged, and duplicates are harmless.

### 5.3 Mailbox sync job
```
acquire lease: UPDATE mailbox SET syncLeaseUntil = now()+2m, syncStartedAt = now()
               WHERE id=? AND (syncLeaseUntil IS NULL OR syncLeaseUntil < now())
   └─ 0 rows → another sync is running → exit (it re-checks at the end)
if status != ACTIVE → exit
pageToken = null
loop:
   res = history.list(startHistoryId = syncCursor, historyTypes=['messageAdded'], pageToken)
       404 → set syncState=FULL_SYNC_REQUIRED, enqueue mailbox-backfill(since = lastSyncedAt − 1 day), exit
   for each added message whose labels exclude SPAM/TRASH/DRAFT/SENT/CHAT:
       INSERT EmailMessage(PENDING) ON CONFLICT DO NOTHING
       enqueue email-process jobId=email:<rowId> priority=1
   pageToken = res.nextPageToken; if none → break
syncCursor = res.historyId; lastSyncedAt = now(); release lease          ← only after every row is durably inserted
if syncRequestedAt > syncStartedAt → re-enqueue sync (covers notifications that arrived mid-run)
```
- **At-least-once and idempotent:** if the job crashes before the checkpoint moves, the retry replays the
  same history and the unique constraint absorbs it.
- **Reordered or delayed notifications** don't matter. The job never uses the notification's historyId as
  a checkpoint. It always reads from the stored `syncCursor` to "now".
- **Expired checkpoint (404)** falls back to a bounded `messages.list` resync, as in 5.1. Then the checkpoint is reset from `getProfile`.
- **Local dev:** Pub/Sub cannot push to localhost, so `sync-sweep` runs every 60s in dev, which is effectively polling.
  The same job is the production safety net, so dev and prod use the same code path.

### 5.4 Email process job
```
row = load EmailMessage; if status ∈ {PROCESSED, IGNORED, NEEDS_REVIEW} → return     (idempotent)
mailbox ACTIVE? else → return
mark PROCESSING, attempts++
meta = messages.get(format=metadata, headers=From,To,Subject,Date,List-Unsubscribe,Auto-Submitted)   404 → IGNORED (deleted)
store metadata (from, to, subject, snippet, receivedAt)
① Rule prefilter (no AI, no cost): drop if the sender is the user, or it has auto-reply headers
② Triage (small model, headers + snippet only): { isRecruitment, category, language, confidence }
      NOT_RELEVANT with confidence ≥ 0.8 → IGNORED and clear subject/from/to/snippet (ids + status only)
      uncertain → treated as a candidate (triage leans toward recall)
③ msg = messages.get(format=full) — only candidates' bodies are ever downloaded
④ Extract (stronger model, cleaned body ≤ ~12k chars + parsed text/calendar part if present, structured output) → ExtractionV1
⑤ Zod validate → normalize → grounding checks (§6.3)
⑥ Matching engine (§7) → one Postgres transaction:
      attach event | create application + event | create MatchReview | store as unattached
      recompute derived columns; upsert contacts
      mark row PROCESSED / NEEDS_REVIEW with category + extraction
```
- The body is decoded from MIME, HTML is converted to text, quoted replies and signatures are stripped, and the text is truncated.
  It lives **in memory only** for the length of the job.
- **Triage sees headers + snippet only.** That is the least data, but triage recall is the main risk. The eval set measures
  triage recall separately (target ≥ 98% on recruitment emails). If it falls short, triage moves to the first ~1k body chars
  and the full fetch moves before triage. This is a documented, measured fallback, not a guess.
- **Retries:** `attempts: 6`, exponential backoff (base 30s, jitter).
  - Transient (network, Gmail 429/5xx, OpenAI 429/5xx, DB serialization error) → throw → retried.
  - Permanent (Zod failure after one repair attempt, message 404) → `UnrecoverableError` → row `FAILED` with `lastErrorCode`.
  - `invalid_grant` → mailbox `REAUTH_REQUIRED`, the job stops quietly. Rows stay `PENDING` and resume after reconnect.
  - When retries run out, the `failed` handler marks the row `FAILED`. `POST /admin/emails/:id/retry` (internal) re-drives it.
- **Rate limits:** BullMQ limiter on `email-process` (per-worker global), plus Gmail per-user quota awareness
  (messages.get = 5 units, user limit 250 units/s, so this is not a concern at our concurrency).
- **Logging:** pino with redaction paths for `subject`, `snippet`, `body`, `*token*`, `authorization`. Log ids and
  error codes, never content. Sentry `beforeSend` scrubs the same fields.

## 6. AI classification & extraction

### 6.1 Two-stage calls
| Stage | Input | Model | Output |
|---|---|---|---|
| Triage | from, subject, snippet, ~1k body chars | small/cheap (`OPENAI_TRIAGE_MODEL`) | category + confidence |
| Extract | from, to, subject, date, cleaned body | stronger (`OPENAI_EXTRACT_MODEL`) | ExtractionV1 |

Model names are env config, not hardcoded. Most inbox mail is irrelevant, so triage keeps cost low.
Both calls use OpenAI **Structured Outputs** with a JSON schema generated from the Zod schema
(the SDK's `zodResponseFormat` helper), and the response is still re-validated with Zod.

### 6.2 ExtractionV1 (lives in `packages/shared`)
```ts
const ExtractionV1 = z.object({
  category: EmailCategoryEnum,
  categoryConfidence: z.number().min(0).max(1),
  isActualApplicationEmail: z.boolean(),   // false for job alerts, newsletters, marketing
  company:        z.string().min(1).nullable(),
  jobTitle:       z.string().min(1).nullable(),
  jobReqId:       z.string().nullable(),
  location:       z.string().nullable(),
  employmentType: EmploymentTypeEnum.nullable(),
  applicationDate: z.string().date().nullable(),          // ISO date
  applicationSource: ApplicationSourceEnum.nullable(),
  applicationUrl: z.string().url().nullable(),
  salaryText:     z.string().nullable(),
  recruiter: z.object({ name: z.string().nullable(), email: z.string().email().nullable() }).nullable(),
  assessment: z.object({ deadline: z.string().datetime({ offset: true }).nullable(), platform: z.string().nullable() }).nullable(),
  interview: z.object({
    startsAt: z.string().datetime({ offset: true }).nullable(),
    format: z.enum(['PHONE','VIDEO','ONSITE','UNKNOWN']).nullable(),
    round: z.string().nullable(),
  }).nullable(),
  nextSteps: z.string().nullable(),
  instructions: z.string().nullable(),
});
```
The prompt rules: *"Return null for anything not explicitly stated. Never infer a company from a job-board sender.
A job alert or recommendation listing roles the user has not applied to is NOT_RELEVANT."*
The prompt is versioned (`promptVersion` is stored on each EmailMessage).

### 6.3 Validation beyond Zod (anti-hallucination)
- **Grounding:** `jobReqId`, `recruiter.email` and `applicationUrl` must appear literally in the email text. Otherwise they are set to null.
  `company` must appear in the text or the sender display name, or match the sender's domain (unless it is an ATS domain).
- **ATS sender domains** (greenhouse.io, lever.co, myworkdayjobs.com, ashbyhq.com, smartrecruiters.com, icims.com, …)
  are kept in a list and **never used as company identity**.
- **Dates:** relative phrases are resolved against the email's `receivedAt` and the user's timezone. A date more than 2 years from `receivedAt` → null.
- **Normalization:** `companyNormalized` = lower-case, strip punctuation and legal suffixes (inc, llc, ltd, gmbh, pvt, …).
  `jobTitleNormalized` = lower-case, collapse seniority synonyms (sr→senior), strip requisition codes in brackets.
- **Creation guard:** a new Application can only be created from an email when
  `isActualApplicationEmail && category ∈ CREATION_ELIGIBLE && company != null && confidence ≥ 0.7`.
  `CREATION_ELIGIBLE` = every category that implies the user applied: APPLICATION_RECEIVED, ASSESSMENT_*, INTERVIEW_*,
  SHORTLISTED, REJECTED, OFFER_*. It **excludes** RECRUITER_OUTREACH, ADDITIONAL_INFORMATION_REQUESTED and OTHER_RECRUITMENT.

### 6.4 Quality measurement
Phase 4 includes a **labeled fixture set** of 100+ anonymized emails across all categories, including job alerts and
marketing. A `pnpm eval` script reports per-category precision/recall and extraction field accuracy.
Prompt or model changes are judged against it. This is the only honest way to know whether classification is "correct".

## 7. Application matching engine

Pure function: `match(extraction, emailMeta, candidates) → MatchDecision`. Candidates are the user's non-merged
applications with activity in the last 12 months, the same `companyNormalized`, the same thread, or the same contact email.

### 7.1 Hard rules (checked first, in order)
| # | Rule | Result |
|---|---|---|
| H1 | An existing event's email shares `providerThreadId` **and** there is no jobReqId/title conflict | MATCH (high) |
| H2 | Same `companyNormalized` and same `jobReqId` (both non-null) | MATCH (high) |
| H3 | Both have non-null, **different** `jobReqId` | NEVER match this candidate |
| H4 | Both titles present and similarity < 0.5 | NEVER match this candidate (different position, edge case 2) |

### 7.2 Scored rules (remaining candidates, same company)
| Signal | Weight |
|---|---|
| Title similarity (token-set + trigram), ≥ 0.85 | +0.6 |
| Title similarity 0.5–0.85 | +0.3 |
| Contact/recruiter email already on the application | +0.3 |
| Sender address seen on a previous event of the application | +0.2 |
| Extracted title missing **and** candidate is the only non-terminal application at this company | +0.4 |
| Candidate is terminal (Rejected/Hired/Withdrawn) **and** email is newer than 60 days after its last event | −0.3 |

### 7.3 Decision
- Best score ≥ **0.8** and margin over the runner-up ≥ 0.2 → **attach** to the best candidate.
- Best score in **0.4–0.8**, or two candidates within 0.2 → **review**: a `MatchReview` with the top 3 candidates and
  their reasons. The email is held; no event is attached. The user picks *attach to X / create new / ignore*.
- Otherwise there is no match. If the creation guard (§6.3) passes → **create** an Application + first event.
  Otherwise the email is stored as an unattached recruitment email (outreach goes here).
- A created application with `jobTitle = null` gets `needsReview = true` ("Role unknown").
- **Attaching an email to an existing application fills only its null fields** (location, req id, salary, …).
  It never overwrites a non-null value, so user edits always win (§0.1 G4).

Thresholds are constants in one file and are covered by table-driven unit tests for every edge case in §12.
User corrections (reassign, merge, review resolutions) are recorded. Learning from them is a later phase.

### 7.4 Correction operations
- **Merge** A into B: move A's events, contacts, notes and reminders to B. Set `A.mergedIntoId = B`. Add an `APPLICATION_MERGED` event on B. Recompute B.
- **Detach event**: move the event to another application or a new one. Add `EMAIL_REASSIGNED` on both. Recompute both.
- Every correction runs in a single transaction.

## 8. Status derivation

Pure function `deriveStatus(events) → { status, appliedAt, firstResponseAt, lastActivityAt, reachedInterview, reachedOffer }`.

**Category → status effect**

| Event | Status effect |
|---|---|
| APPLICATION_RECEIVED | Applied |
| APPLICATION_SHORTLISTED, ASSESSMENT_COMPLETED, INTERVIEW_COMPLETED | Under Review |
| ASSESSMENT_INVITATION | Assessment |
| INTERVIEW_INVITATION, INTERVIEW_RESCHEDULED | Interview |
| OFFER_RECEIVED | Offer |
| OFFER_ACCEPTED | Hired |
| OFFER_DECLINED | Withdrawn |
| APPLICATION_REJECTED | Rejected |
| RECRUITER_OUTREACH, ADDITIONAL_INFORMATION_REQUESTED, OTHER_RECRUITMENT | *none* |
| MANUAL_STATUS_CHANGE | the chosen status (On Hold and Withdrawn are mostly set this way) |

**Algorithm.** Take non-voided events that have a status effect and sort them by `occurredAt` (email date, not processing time).
The status is the effect of the **latest** one, with one exception: an `Applied` effect never moves the status
*backwards* from Assessment, Interview or Offer. This covers late or duplicate confirmations (edge cases 7 and 14).
- A manual status change is an event dated "now". It wins until a **newer** email event arrives, then the email wins.
  Older delayed emails never override a manual correction. `statusSource` shows which one is in effect.
- `appliedAt` = the extracted `applicationDate` if present, else the earliest APPLICATION_RECEIVED, else the earliest event.
- `firstResponseAt` = the earliest company-initiated event after `appliedAt`, excluding APPLICATION_RECEIVED (an automatic acknowledgement is not a response).

## 9. Follow-ups

- The hourly job finds applications with status ∈ {Applied, Under Review}, `lastActivityAt` older than the user's
  `followUpAfterDays`, and no PENDING/SNOOZED reminder. It creates a `NO_RESPONSE` reminder.
  Interview status with no activity for N days creates a `POST_INTERVIEW` reminder.
- Snoozed reminders whose `snoozedUntil` has passed go back to PENDING.
- A new company event on the application auto-dismisses its open reminders.
- **No outbound email, ever, in v1.** The UI can offer a "copy follow-up template" or a `mailto:` link. Both are explicit user actions.

## 10. Analytics definitions

Population: applications where `mergedIntoId IS NULL`. Archived applications still count, because history is history.
Bucket by `appliedAt` in the user's timezone. Applications with null `appliedAt` use the first event date.

| Metric | Definition |
|---|---|
| Total applications | count(population) |
| Applications this month | `appliedAt` in the current calendar month (user TZ) |
| Awaiting response | status ∈ {Applied, Under Review} and `firstResponseAt IS NULL` |
| Assessments / Interviews / Offers / Rejections (overview tiles) | **current** status = that status |
| Response rate | apps with `firstResponseAt` ÷ apps — **cohort**: only apps with `appliedAt` ≥ 14 days ago, so recent apps don't drag it down |
| Interview conversion (application → interview) | apps with `reachedInterview` ÷ apps (same cohort rule) |
| Rejection rate | apps that ever had REJECTED ÷ apps that got any response |
| Time to first response | **median** and mean of `firstResponseAt − appliedAt`, over apps where both exist |
| By company / by source / per week & month | grouped counts over population |

"Ever reached" flags come from events, not current status. That way an application rejected after an interview still counts as interviewed.
Everything is computed with SQL on request. Per-user volumes (hundreds of rows) don't justify a separate analytics store.

## 11. API contracts

REST under `/api/v1`, JSON. Requests and responses are Zod schemas in `packages/shared` (one source of truth for api and web).
Session cookie auth on everything except `/auth/*` and `/webhooks/*`.

**Errors:** `{ "error": { "code": "NOT_FOUND", "message": "…", "details"?: … } }`. Codes: VALIDATION_ERROR (400),
UNAUTHENTICATED (401), FORBIDDEN (403, e.g. failed Origin check), NOT_FOUND (404), CONFLICT (409),
PAYLOAD_TOO_LARGE (413), RATE_LIMITED (429), INTERNAL (500), SERVICE_UNAVAILABLE (503, readiness).
The list lives in `packages/shared/src/api.ts` (`ERROR_HTTP_STATUS`).
**Pagination:** cursor-based. `?limit=50&cursor=<opaque>` → `{ items, nextCursor }`.

### Auth & account
| Method | Path | Notes |
|---|---|---|
| GET | `/auth/google/start` | 302 to Google (login scopes) |
| GET | `/auth/google/callback` | sets session cookie, 302 to `/dashboard` or `/onboarding` |
| POST | `/auth/logout` | 204 |
| GET | `/me` | `{ id, email, name, avatarUrl, timezone, followUpAfterDays, mailboxes: [{ id, provider, status, emailAddress, lastSyncedAt }] }` |
| PATCH | `/me` | `{ timezone?, followUpAfterDays? }` |
| DELETE | `/me` | revoke Google tokens, delete all user data, 204 |

### Mailboxes
Modelled as a collection from day one (D5). v1 allows at most one mailbox per user, enforced by `MAX_MAILBOXES_PER_USER = 1`.

| Method | Path | Notes |
|---|---|---|
| GET | `/mailboxes` | `[{ id, provider, emailAddress, status, lastSyncedAt, subscriptionExpiresAt, backfill: { days, state, completedAt } }]` |
| GET | `/mailboxes/gmail/connect` | 302 to Google (gmail.readonly). 409 `MAILBOX_LIMIT` if the user is at the limit |
| GET | `/mailboxes/gmail/callback` | stores tokens, starts watch + backfill |
| POST | `/mailboxes/:id/resync` | `{ days: 30 \| 60 \| 90 }` → bounded re-import (idempotent) |
| DELETE | `/mailboxes/:id?purge=bool` | stop watch, revoke, delete tokens |
| POST | `/webhooks/gmail` | Pub/Sub push, OIDC-verified, 204. **Not** under `/api/v1`, and served on the Railway domain directly |
| GET | `/health/live`, `/health/ready` | Railway domain. Live = process up; ready = DB + Redis reachable. No details leaked |

### Applications
| Method | Path | Notes |
|---|---|---|
| GET | `/applications` | filters `status[]`, `company`, `from`, `to`, `employmentType[]`, `source[]`, `q`, `needsReview`; `sort=appliedAt\|lastActivityAt\|company`; returns rows `{ id, companyName, jobTitle, location, appliedAt, status, lastActivityAt, nextAction, needsReview }` |
| POST | `/applications` | manual create `{ companyName, jobTitle?, location?, appliedAt?, source?, employmentType?, applicationUrl?, status? }` → adds a CREATED_MANUALLY event |
| GET | `/applications/:id` | application + events (with email subject/snippet/Gmail link) + contacts + notes + reminders |
| PATCH | `/applications/:id` | edit descriptive fields only (status goes through its own endpoint) |
| POST | `/applications/:id/status` | `{ status, note? }` → MANUAL_STATUS_CHANGE event |
| POST | `/applications/:id/archive` / `unarchive` | |
| DELETE | `/applications/:id` | hard delete (events cascade; source emails return to "unattached") |
| POST | `/applications/:id/merge` | `{ sourceApplicationId }` |
| POST | `/applications/:id/events/:eventId/move` | `{ targetApplicationId \| null }` (null → new application) |
| GET/POST | `/applications/:id/notes` | |
| PATCH/DELETE | `/notes/:id` | |

### Review queue & unattached emails
| Method | Path | Notes |
|---|---|---|
| GET | `/reviews?status=PENDING` | each with email summary + candidate applications + reasons |
| POST | `/reviews/:id/resolve` | `{ action: 'ATTACH', applicationId } \| { action: 'CREATE' } \| { action: 'DISMISS' }` |
| GET | `/emails?category=&attached=false` | recruitment emails not linked to an application (outreach, etc.) |
| POST | `/emails/:id/create-application` | convert to an application |

### Follow-ups
| Method | Path | Notes |
|---|---|---|
| GET | `/follow-ups?status=` | due/snoozed reminders with application summary |
| POST | `/applications/:id/follow-ups` | manual `{ dueAt, note? }` |
| POST | `/follow-ups/:id/complete` | also adds a FOLLOW_UP_COMPLETED event |
| POST | `/follow-ups/:id/snooze` | `{ until }` |
| PATCH | `/follow-ups/:id` | `{ note }` |
| POST | `/follow-ups/:id/dismiss` | |

### Dashboard & analytics
| Method | Path | Notes |
|---|---|---|
| GET | `/dashboard/overview` | tile counts (§10) + pending review count + due follow-ups count |
| GET | `/dashboard/activity?limit=20` | recent events across applications |
| GET | `/analytics?from&to&granularity=week\|month` | `{ series: [{bucket, applications, responses, interviews}], byCompany, bySource, rates: {...}, timeToFirstResponse: {medianHours, meanHours, n} }` |

## 12. Edge cases → where they are handled

| # | Edge case | Handling |
|---|---|---|
| 1 | Several emails for one application | Matcher H1/H2/scoring → events appended |
| 2 | Several applications at one company | H3 (different req id) / H4 (dissimilar title) block merges |
| 3 | Duplicate Gmail notifications | Webhook only signals; sync job id dedupe; checkpoint-based |
| 4 | Duplicate processing | `UNIQUE(mailboxId, providerMessageId)`, status check, `UNIQUE(event.emailMessageId)` |
| 5 | Recruiter on different addresses | Matching keys on company + title + req id; sender is only a bonus signal; ATS domains ignored |
| 6 | Missing title/company | No company → never creates (unattached). No title → only-active-app rule or "Role unknown" + needsReview |
| 7 | Email before confirmation | Interview invite can create the application; later confirmation matches it and sets `appliedAt`; status doesn't regress |
| 8 | Applied, no confirmation | First later email creates it, or manual add |
| 9 | Manually added applications | `origin=MANUAL`; future emails match them like any other |
| 10 | Manual status correction | MANUAL_STATUS_CHANGE event; precedence rules in §8 |
| 11 | Watch expiry | Daily `watch-renew` for watches expiring within 48h; sweep detects missing watches |
| 12 | Failed processing | Classified retries, exponential backoff, FAILED state + re-drive |
| 13 | Uncertain matches | MatchReview queue, never auto-merged |
| 14 | Reordered/delayed notifications | Sync reads from checkpoint; status ordered by `occurredAt` |
| + | Token revoked by user in Google settings | `invalid_grant` → REAUTH_REQUIRED + banner |
| + | Same Gmail connected by two accounts | `UNIQUE(provider, emailAddress)` → 409 on connect |
| + | Message deleted before processing | Gmail 404 → IGNORED |
| + | Thread reused by recruiter for a different role | H1 requires no req-id/title conflict |

## 13. Security & reliability checklist

- [ ] gmail.readonly only, requested in a separate consent. Google verification + CASA before public launch (D3, §3).
- [ ] CASA readiness from Phase 1: dependency audit + secret scanning in CI, no human access to email content in internal tools, documented data flows.
- [ ] Tokens AES-256-GCM encrypted, key in env, versioned. Never serialized in API responses (DTO allow-lists, not `select *`).
- [ ] httpOnly/Secure/SameSite session cookies. Hashed session tokens. Origin check on mutations.
- [ ] Pub/Sub push authenticated with OIDC. Payload treated as a signal only.
- [ ] All repository calls user-scoped. Cross-tenant integration tests.
- [ ] No bodies persisted. Logs and Sentry redact subject/snippet/body/tokens.
- [ ] Zod at every boundary: env, HTTP input, AI output, Gmail parsing.
- [ ] Idempotent jobs, unique constraints, checkpoints committed after durable writes.
- [ ] Rate limiting on auth endpoints (`express-rate-limit`, Redis store).
- [ ] `helmet` security headers. Strict CSP on web.
- [ ] Account deletion removes all data and revokes Google access.
- [ ] Privacy policy discloses that email content is sent to OpenAI for classification and extraction, consistent with Google's Limited Use policy. Wording drafted in Phase 8, before verification.

## 14. Additional technologies (and why)

Only things not in the brief, each with a reason:

| Tool | Why |
|---|---|
| pnpm workspaces | Monorepo sharing Zod contracts between web/api/worker without publishing packages |
| `googleapis` + `google-auth-library` | Official Gmail/OAuth clients. `google-auth-library` also verifies Pub/Sub OIDC tokens |
| pino | Structured JSON logs with built-in path **redaction** (needed by the "never log email content" rule) |
| Vitest + Supertest | Unit tests for matcher/status, HTTP tests for tenant isolation |
| helmet, express-rate-limit | Standard Express hardening |
| `html-to-text` | Turns HTML emails into compact text for the model (fewer tokens, less noise) |
| `@prisma/adapter-pg` | Prisma 7's Postgres driver adapter (required by Prisma 7's architecture) |
| ESLint + Prettier | Linting/formatting, including a rule that bans `console.*` in server code so logs always go through redaction. The web app uses `@next/eslint-plugin-next` and `eslint-plugin-react-hooks` directly (ESLint 10; see PHASE-1.md deviation 10) |
| esbuild | Bundles api and worker into one file each at build time. Workspace packages ship TypeScript source, so they need compiling; npm packages stay external. Added in Phase 1 |
| gitleaks (CI only) | Secret scanning: part of CASA/ASVS readiness (D3) |

Rejected on purpose: NextAuth (the backend must own Google tokens, so splitting auth across two servers adds risk),
WebSockets (polling is enough for v1), a separate analytics DB (the volumes don't need one), LangChain (one structured call doesn't need a framework).

## 15. Delivery phases

Each phase ends with passing typecheck, lint and tests, plus a short demo. Nothing ships as a mock presented as real.

| Phase | Scope | Done when |
|---|---|---|
| **0** | This document + schema | You approve it, or ask for changes |
| **1** | Foundation: see [phases/PHASE-1.md](phases/PHASE-1.md) | Defined in the phase plan |
| **2** | Google sign-in, sessions, Gmail connect/disconnect/revoke, token encryption | You can sign in and connect a Gmail account; tokens are encrypted in the DB |
| **3** | Watch + Pub/Sub webhook + history sync + checkpoint-expiry resync + backfill + watch renewal + sweep. Emails ingested as metadata-only rows | New emails appear as EmailMessage rows within seconds (prod) or ≤60s (dev) |
| **4** | Triage + extraction + Zod + grounding + labeled fixture set and eval script | The eval reports precision/recall per category |
| **5** | Matching engine + status derivation (heavily unit-tested) + persistence + review queue + merge/move | Every §12 case has a passing test |
| **6** | Dashboard: overview, applications table + filters, application detail + timeline, review queue, manual add/edit/status | End-to-end: apply → email → row appears |
| **7** | Follow-ups + analytics | Metrics match the §10 definitions on fixture data |
| **8** | Hardening: Sentry, rate limits, account deletion, Dockerfiles, Railway/Vercel deploy, Google verification prep | Production deploy |

## 16. Open decisions

All Phase 0 decisions were resolved on 2026-12-11; see §19. Still open, but not blocking until the phase named:
- Privacy-policy wording for the AI disclosure (Phase 8).
- Production domain name (needed for the Google consent screen and OAuth redirect URIs before Phase 2 is used outside localhost).

## 17. Key decisions & trade-offs

| Decision | Alternative considered | Why this choice | Cost we accept |
|---|---|---|---|
| **The database is the idempotency layer** (unique constraints + status checks); BullMQ job ids are only an optimization | Rely on BullMQ job-id dedupe | Redis can evict or lose keys, and completed jobs get cleaned up, so Redis dedupe isn't durable. Postgres constraints are | One extra indexed lookup per step |
| **Deterministic rule + score matcher** | Ask the LLM "which application does this belong to?" | Testable with table-driven tests, explainable ("matched on req id"), free, stable across model changes. LLM matching fails silently and can't be unit-tested | Some cases a human would see as obvious land in the review queue. An LLM tiebreaker for the review band can be added later, measured against the eval set |
| **Two AI calls** (cheap triage → full extraction) | One extraction call per email | Most mail is irrelevant. Triage costs a fraction of extraction | Two prompts to maintain; relevant mail sees slightly more latency |
| **No email bodies stored** | Store bodies for reprocessing and display | Much smaller breach impact and an easier privacy story; Gmail stays the source of truth and can be re-fetched | The detail view shows a snippet plus "Open in Gmail", not the full email |
| **Derived status cached on Application**, recomputed in the event's transaction | Compute status from events on every read | Simple, indexed list filters and analytics | Derivation must go through one function; enforced by keeping event writes in one service |
| **Separate api and worker processes** | One process, or serverless functions | The webhook must ACK in milliseconds; workers need long-running Redis connections, which serverless handles badly; they scale independently | Two Railway services instead of one |
| **Server-side sessions** (hashed tokens in Postgres) | JWT | Can be revoked instantly (logout, account deletion, compromise); there is only one backend, so stateless tokens buy nothing | One indexed DB read per request (cacheable later) |
| **Same-origin proxy** (Next rewrites `/api` → Railway) | Cross-site cookies + CORS | First-party cookies, no CORS, simpler CSRF | One extra network hop through Vercel's edge |
| **Polling refetch** for dashboard freshness | SSE / WebSockets | Email latency is already seconds to minutes; realtime would need sticky connections and a pub/sub fan-out | Up to ~30s extra delay before a new application shows |
| **One Postgres, app-level tenant scoping** | Postgres RLS from day 1 | Prisma + RLS needs per-request session variables and adds a lot of friction; a scoped repository layer plus cross-tenant tests covers v1 | Defense in depth is postponed; RLS is listed as a hardening item |
| **Checkpoint-based sync with a periodic sweep** | Trust each push notification | Pushes can be lost, duplicated or reordered; the checkpoint plus sweep converges anyway | A sweep query every 15 minutes |

## 18. Scale envelope

A rough sizing to check that the architecture isn't under- or over-built. These are assumptions, not measurements.

- 10,000 active users × ~100 inbound emails/day ≈ **1M emails/day ≈ 12/s on average**, peaks of ~5×.
- After the rule prefilter and triage, roughly **3–5% reach extraction**: about 30–50k extraction calls a day.
- Each email takes a few hundred ms of Gmail I/O and 1–3s of OpenAI latency. Jobs are I/O-bound, so a few worker
  containers at concurrency 10–20 handle the peak. Throughput is limited by OpenAI rate limits and the Gmail per-project quota, not by our CPU.
- Postgres: ~1M EmailMessage rows a day, if every email gets a row. **Retention rule:** IGNORED rows are kept for
  30 days, long enough for the idempotency window and debugging, then deleted by a cleanup job. Recruitment rows are kept.
- Scale levers, in order of need: more worker replicas → a Postgres read replica for analytics → splitting the
  `email-process` queue by stage. None of these is needed for v1.

## 19. Agreed baseline (decision log)

The baseline for all development. To change an entry, edit it here with the date and the reason.

| ID | Date | Decision | Details & engineering consequences |
|---|---|---|---|
| **D1** | 2026-12-11 | **Initial import: last 60 days, configurable** | `BACKFILL_DAYS` env, default 60, allowed 30/60/90, stored per mailbox. Two passes, recruitment-first. Metadata-first fetch; bodies only for triage candidates; ignored emails keep ids only (§5.1, §5.4) |
| **D2** | 2026-12-11 | **Same-origin: Vercel proxies `/api/*` to Railway** | `__Host-` cookie, HttpOnly, Secure, SameSite=Lax. No CORS. Origin check on mutations. OAuth redirect URIs on the app origin. Railway domain stays reachable for the webhook, health and `/internal/*` (§3) |
| **D3** | 2026-12-11 | **Google restricted-scope verification + CASA before public launch** | `gmail.readonly` only. Verified that `gmail.metadata` is also restricted, so there is no lighter path. ASVS-style controls built in from Phase 1. Testing-mode 7-day token expiry handled by the REAUTH flow (§3) |
| **D4** | 2026-12-11 | **pnpm + Node.js 24, pinned everywhere** | Toolchain pins and policy below |
| **D5** | 2026-12-11 | **v1 limits: inbound only, one Gmail account per user, English-first** | Built so they can be lifted without restructuring — see the extensibility table below |

### D4: toolchain pins

| Tool | Pinned version | Where it is enforced |
|---|---|---|
| Node.js | **24.24.0** (Active LTS "Krypton", released 2026-12-07) | `.node-version`; `engines.node: "24.24.0"`; Docker `FROM node:24.24.0-bookworm-slim`; CI `setup-node` reads `.node-version`. **Vercel pins only the major** (`24.x`), so the frontend build can float within 24.x; this is acceptable because the frontend doesn't run any of the backend's version-sensitive code |
| pnpm | **12.29.0** | `packageManager: "pnpm@12.29.0"` in root `package.json` (read by CI's pnpm/action-setup and Vercel; installed globally in Docker); `engineStrict: true` in `pnpm-workspace.yaml` (pnpm 12 ignores `.npmrc` for these). *(Updated 2026-12-15: no Corepack; local Node comes from `devEngines.runtime`, which makes pnpm download Node 24.24.0 for the project's scripts)* |
| TypeScript | **6.0.3** | Exact devDependency. *Not* 7.0 yet: 7.0 is the new native compiler, and its support in Next.js's type-check and typescript-eslint has not been verified. Re-evaluate after Phase 1 |
| Dependencies | exact versions (`saveExact: true`) | `pnpm-lock.yaml` committed; `pnpm install --frozen-lockfile` in CI, Docker and Vercel. Security overrides are listed, with their advisory, in `pnpm-workspace.yaml` |
| ESLint | **10.16.0** | *(Added 2026-12-15)* Root devDependency. ESLint 9 is end-of-life; see PHASE-1.md deviation 10 |
| Postgres / Redis (local) | **Postgres 17.10, Redis 8.12.2**; majors to match Railway's managed instances (confirmed at the start of Phase 2) | Homebrew services locally; `docker-compose.yml` and CI service containers use `postgres:17.10-bookworm` and `redis:8.12.2-alpine`. *(Updated 2026-12-15: local development is Mac-native; see PHASE-1.md deviation 6)* |

Upgrades are deliberate PRs, never drive-by changes. Dependabot opens them weekly; majors of the pinned tools above are excluded and upgraded by hand.

### D5: extensibility (lifting the v1 limits later)

| Future capability | What is already in place | What adding it takes |
|---|---|---|
| **More mailboxes per user** | `User 1─* MailboxConnection`; API is `/mailboxes` (a collection); every email row carries `mailboxId`; matching works per user, not per mailbox | Raise `MAX_MAILBOXES_PER_USER`; add a mailbox switcher in the UI |
| **More providers** (Outlook, IMAP) | `MailProvider` enum; provider-neutral columns (`providerMessageId`, `syncCursor`, `subscriptionExpiresAt`); sync orchestration in `core/mail`, Gmail-specific code isolated in `core/mail/gmail` | A new adapter implementing the same narrow interface (start/renew/stop subscription, list changes since cursor, list window, get metadata, get full, revoke) + a webhook route. The interface is *extracted from* the Gmail adapter, not designed in advance |
| **More languages** | `EmailMessage.language` set by triage; prompts versioned; the eval set is labeled by language | Add labeled fixtures for the language, tune or translate prompts, add locale rules for normalization (legal suffixes, title synonyms) |
| **Outbound mail** (G2) | `SENT` is excluded by one label filter | Remove the filter for user-sent mail and add event types for user-sent messages. This touches privacy disclosures, so it's a product decision |
| **Microsoft / other sign-in** | Login (identity) and mailbox (data) are already separate | Move `User.googleSubject` into an `AuthIdentity` table (one small migration) |

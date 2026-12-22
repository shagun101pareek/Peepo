# Phase 3B: Real-time Gmail sync

> Status: **verified locally** (`pnpm lint`, `typecheck`, `test`, `test:int`, `db:drift`, `build`
> green). Production Pub/Sub infrastructure is **not** provisioned by this change.

## Goal

After historical import listing finishes, Peepo registers a Gmail watch, catches up from the
stored `syncCursor`, and keeps ingesting mailbox activity as metadata-only `EmailMessage` rows.

**In scope:** `users.watch` / `users.stop`, Pub/Sub webhook, `history.list`, cursor safety,
BullMQ `mailbox-sync` / `watch-renew` / `sync-sweep`, expired-cursor recovery.

**Out of scope:** AI triage/extraction, matching, dashboard UI, storing email bodies, deploying
Pub/Sub or changing production infrastructure.

## Sequence

1. Phase 3A stores profile `historyId` as `syncCursor` and runs listing.
2. Listing drain (`backfillCompletedAt` set, `backfillPass` null) is distinct from metadata-job
   completion. Live sync does not wait for pending `email-process` jobs.
3. Register `users.watch` **before** catch-up. Persist `expiration` on `subscriptionExpiresAt`.
   Never copy watch `historyId` onto `syncCursor`.
4. Catch-up `history.list` starts at the stored `syncCursor`.
5. Live notifications hit `POST /webhooks/gmail`. The payload is a signal only.

## History API

`users.history.list` is requested with `historyTypes` `messageAdded`, `messageDeleted`,
`labelAdded`, `labelRemoved`. Records are read from `messagesAdded`, `messagesDeleted`,
`labelsAdded` and `labelsRemoved`. The duplicate `history[].messages` field is ignored.

- `messagesAdded` inserts visible mail.
- `labelsAdded` / `labelsRemoved` ingest mail that becomes visible (for example leaving TRASH).
- `messagesDeleted` marks a metadata-less `PENDING` row `IGNORED`.
- Cursor advances to the response `historyId` only after every page is durable.
- HTTP 404 sets `FULL_SYNC_REQUIRED`, runs a bounded `messages.list` from `lastSyncedAt − 1 day`,
  then resets the cursor from `users.getProfile`.

## Jobs and idempotency

- `mailbox-sync` job id: `sync-<mailboxId>`. In-flight duplicates are ignored.
- Completed or failed jobs that still hold that id are removed before re-add. Sync jobs also
  set `removeOnComplete` / `removeOnFail`.
- Mailbox listing lease (`syncLeaseUntil`) serializes backfill, live sync and recovery.
  `email-process` does not take that lease.
- Database unique `(mailboxId, providerMessageId)` remains the durable idempotency layer.

## Lifecycle

- Disconnect calls `users.stop` (best effort), then revokes tokens and clears watch expiry.
- Reconnect with a completed listing enqueues catch-up; it does not re-import.
- Daily `watch-renew` renews watches expiring within 48h and never writes `syncCursor`.
- `sync-sweep` runs every 60s in development/test and every 15 min in production.

## Local development and infrastructure

Pub/Sub cannot push to localhost. Leave `GMAIL_PUBSUB_TOPIC` and the push webhook variables
unset locally; sweep drives catch-up. Production requires:

- `GMAIL_PUBSUB_TOPIC` on the worker
- `GMAIL_PUSH_AUDIENCE` and `GMAIL_PUSH_SERVICE_ACCOUNT` on the API

Operator setup (not executed here): create the topic, grant publish to
`gmail-api-push@system.gserviceaccount.com`, and create an OIDC push subscription to
`https://<api-host>/webhooks/gmail`.

## Checks

Verified locally against `peepo` / `peepo_test` and Redis DB 0/1:

| Suite | Result |
|---|---|
| `pnpm lint` / `format:check` / `typecheck` | passed |
| `pnpm test` | passed |
| `packages/db` int | 5 passed |
| `apps/api` int | 21 passed (includes webhook OIDC, cursor ignore, listing gate) |
| `apps/worker` int | 22 passed (history sync, watch-before-catch-up, lease, recovery, enqueue helper) |
| `pnpm db:drift` / `pnpm build` | passed |

Migrations applied to `postgresql://peepo@localhost:5432/peepo` and `…/peepo_test` only.

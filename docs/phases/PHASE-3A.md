# Phase 3A: Historical Gmail import

> Status: **verified locally on 2026-12-18** (`pnpm test:int` green against local `peepo` /
> `peepo_test` and Redis DB 0/1). Watch, Pub/Sub, and live history sync remain Phase 3B. AI
> classification and matching remain Phase 4+.

## Goal

After a user connects Gmail, Peepo imports a configurable window of historical mail as
metadata-only `EmailMessage` rows, establishes a `syncCursor` for later live sync, and exposes
import progress on the mailbox API.

**In scope:** Gmail `messages.list` / `messages.get` (metadata), two-pass discovery, idempotent
persistence, `syncCursor` + backfill progress/resume, BullMQ `mailbox-backfill` and
metadata-only `email-process`, `POST /mailboxes/:id/import`, disconnect purge.

**Out of scope:** Gmail Watch, Pub/Sub webhooks, `history.list`, AI triage/extraction, application
matching, dashboard UI for import progress beyond existing mailbox fields.

## What landed

- Shared fetch-based Google client in `@peepo/core` (`listMessages`, `getMessageMetadata`, OAuth).
  Token refresh (`accessTokenForMailbox`) is shared by API and worker.
- On connect when `syncCursor` is null: store profile `historyId` as `syncCursor`, set
  `backfillDays` / `backfillFrom` from `BACKFILL_DAYS` (30/60/90, default 60), enqueue pass A.
- Two-pass listing: pass A (ATS domains + subject terms, priority 5), pass B (base query, priority
  10). `BACKFILL_MODE=priority` skips pass B.
- Listing inserts `EmailMessage(PENDING)` with `createMany({ skipDuplicates: true })`. Metadata
  jobs fill headers/snippet only; rule prefilter can mark `IGNORED`. Status stays `PENDING` for
  Phase 4. No bodies stored.
- Resumability via `backfillPass` + `backfillPageToken`. Lease via `syncLeaseUntil`.
- `POST /api/v1/mailboxes/:id/import` with optional `{ days }`. `DELETE …?purge=true` deletes
  email rows. Mailbox views include `backfill.state`: `not_started` | `running` | `completed`.
- Worker env requires Google credentials and token encryption keys (same as API).

## Remaining limitations

- No Gmail Watch / Pub/Sub / incremental `history.list` (Phase 3B). New mail after import is not
  pulled until 3B.
- Reconnect with an existing completed `syncCursor` does not re-import; live resume is Phase 3B.
- `email-process` does not classify or match. Rows stay `PENDING` after metadata.
- Import progress UI is API-only (`backfill.*`); the web settings page does not yet show a progress
  bar.
- ATS domain list is curated and finite; unusual senders rely on pass B.

## Deviations

- Continues Phase 2’s fetch-based Google client (no `googleapis` package).
- `backfillCompletedAt` is set when listing finishes (passes drained of list pages), not when every
  metadata job has completed. Metadata enrichment continues asynchronously.
- BullMQ custom job ids use `-` separators (`backfill-<mailboxId>-A`, `email-<id>`). ARCHITECTURE.md
  shows colon form; BullMQ 6 forbids `:` in custom ids.

## Checks

Verified 2026-12-18 against localhost only:

| Suite | Result |
|---|---|
| `packages/db` int | 5 passed |
| `apps/api` int | 19 passed (connect → cursor, import restart, purge, reconnect without re-import, log redaction) |
| `apps/worker` int | 15 passed (pass A→B, pagination/resume, dedupe, lease, transient retry, 404→IGNORED, invalid_grant, priority mode, disconnected mailbox) |
| Unit / lint / typecheck | passed |

Migrations applied to `postgresql://peepo@localhost:5432/peepo` and `…/peepo_test` only.

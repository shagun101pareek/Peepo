# Phase 5: Application matching

> Status: **implemented locally** for P5.1–P5.6. Review UI and dashboard remain Phase 6.

## Goal

Turn accepted extractions into applications, hold ambiguous matches for the user, and allow
transactional corrections. Email bodies stay in memory only.

**In scope:** matching library, persistence, `MatchReview` creation, `email-process` integration,
`EXTRACTED` catch-up, review resolve APIs, merge and event-move APIs.

**Out of scope:** review UI, dashboard, storing bodies, changing P5.1 matching rules.

## Pipeline

1. Phase 4 triage and extraction are unchanged.
2. Extraction `NEEDS_REVIEW` (`lastErrorCode = extraction_needs_review`) is not matched and never
   creates a `MatchReview`.
3. Accepted extraction is stored as `EXTRACTED`, then matching runs in the same job.
4. Attach / create / unattached → `PROCESSED`. Ambiguous match → `MatchReview` + `NEEDS_REVIEW`
   (`lastErrorCode = match_needs_review`). No event is attached while a review is pending.
5. Catch-up re-enqueues `PENDING`, `PROCESSING` and `EXTRACTED` rows. Matching retries do not
   re-fetch Gmail or re-run extraction.
6. Matching is serialized per user. `UNIQUE(event.emailMessageId)` and `UNIQUE(MatchReview.emailMessageId)`
   make retries idempotent.

## APIs

All routes are under `/api/v1`, require a session, and scope every row by `userId`. Mutations also
require `Origin: APP_ORIGIN`.

| Method | Path | Body / query | Result |
|---|---|---|---|
| GET | `/reviews?status=PENDING` | optional `status` | `{ items: [{ id, status, candidates, email: { id, subject, snippet, fromAddress, receivedAt, category } }] }` |
| POST | `/reviews/:id/resolve` | `{ action: 'ATTACH', applicationId }` \| `{ action: 'CREATE' }` \| `{ action: 'DISMISS' }` | `{ reviewId, status, applicationId }` |
| POST | `/applications/:id/merge` | `{ sourceApplicationId }` | `{ targetApplicationId, sourceApplicationId }` |
| POST | `/applications/:id/events/:eventId/move` | `{ targetApplicationId: uuid \| null }` | `{ eventId, sourceApplicationId, targetApplicationId }` |

Resolve, merge and move are idempotent or conflict if the review/application is already in a
different terminal state. Cross-tenant ids return 404.

## Retention

Recruitment rows (`EXTRACTED`, `NEEDS_REVIEW`, `FAILED`, `PROCESSED`) and `MatchReview` rows are kept
with the email. Ignored-email retention is unchanged from Phase 4.

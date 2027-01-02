# Phase 4: Triage, extraction and evaluation

> Status: **implemented locally** for M1–M5. Matching landed in Phase 5; review UI and dashboard remain Phase 6.

## Goal

Classify inbound Gmail as recruitment or irrelevant, extract structured application facts, and
measure that behaviour on a labeled fixture set. Email bodies stay in memory only.

**In scope:** Gmail full-message retrieval and cleaning, `TriageV1` / `ExtractionV1`, grounding and
date checks, `AiClient` (fake and OpenAI), `email-process` integration, labeled fixtures, `pnpm eval`.

**Out of scope:** application matching, `Application` / `MatchReview` writes, review UI, storing bodies.

## Pipeline

1. Triage uses From, subject and snippet only.
2. High-confidence `NOT_RELEVANT` (`confidence ≥ 0.8`) becomes `IGNORED`. Subject, sender and snippet
   are cleared; ids and status remain.
3. Uncertain triage is treated as a candidate so extraction can decide.
4. Full Gmail content is fetched only for candidates, cleaned in memory, and discarded after the job.
5. Extraction is Zod-validated, dates are resolved, and critical fields are grounded in the source text.
6. Accepted recruitment results become `EXTRACTED`. Uncertain results become `NEEDS_REVIEW`.
7. Matching is performed in Phase 5, after an accepted extraction is stored as `EXTRACTED`.

## Evaluation

`pnpm eval` runs offline by default with a replay fake that returns the labeled gold output and still
applies schema and grounding checks. That baseline proves the harness, fixtures and validators.

Live model measurement is optional:

```sh
pnpm eval
EVAL_PROVIDER=openai OPENAI_API_KEY=... pnpm eval -- --provider openai
```

The report includes recruitment precision/recall, ignore precision/recall, per-category
precision/recall, and field-level extraction accuracy. Fixture bodies are not printed.

The fixture set lives in `packages/core/src/eval/fixtures.ts`. It uses invented companies and
`.example` addresses, and covers every `EmailCategory`, job alerts versus job-board confirmations,
ATS senders, and other edge cases.

English is the evaluated language. Other languages still pass through the same prompts.

## Configuration

| Variable | Role |
|---|---|
| `AI_PROVIDER` | Worker provider: `fake` (default) or `openai` |
| `OPENAI_API_KEY` | Required when `AI_PROVIDER=openai` or live eval is selected |
| `OPENAI_BASE_URL` | Optional OpenAI-compatible base URL |
| `OPENAI_TRIAGE_MODEL` | Default `gpt-5-nano` |
| `OPENAI_EXTRACT_MODEL` | Default `gpt-5-mini` |
| `EVAL_PROVIDER` | Eval provider override; default `fake` |

Never put API keys in the web app, logs or fixtures.

## Privacy

- Gmail bodies are fetched only for candidate messages and exist in worker memory for that job.
- Bodies are not written to Postgres, Redis payloads, logs or error messages.
- Persisted email data is limited to ids, metadata, snippet, and validated extraction JSON.
- `IGNORED` rows keep ids and status only.
- Evaluation fixtures are synthetic. Live eval sends those synthetic texts to the configured model.
- OpenAI API data is not used for training by default; this is re-checked in the privacy policy before launch.

## Retention and cleanup

The daily `cleanup` job:

- deletes expired sessions
- deletes `IGNORED` `EmailMessage` rows whose `processedAt` (or `updatedAt` when `processedAt` is null)
  is older than 30 days

The 30-day window keeps the idempotency anchor long enough to absorb delayed sync and debugging.
After deletion, a later Gmail history event can insert the same provider message again.

Recruitment rows (`EXTRACTED`, `NEEDS_REVIEW`, `FAILED`, `PROCESSED`) are kept. Disconnect with
`purge` still deletes every email row for that mailbox immediately.

## Done when

- `email-process` writes `IGNORED`, `EXTRACTED`, `NEEDS_REVIEW` or `FAILED` without storing bodies
- `pnpm eval` reports triage precision/recall and extraction field accuracy on 100+ fixtures
- cleanup enforces the 30-day `IGNORED` retention rule

# Phase 4: AI triage and structured extraction

> Status: **M1–M3 implemented locally.** Later milestones wait for review of this report.

## Goal

Classify recruitment mail and extract structured application events. Bodies stay in memory
only. Matching, dashboard, and analytics remain out of scope.

## M1: Gmail content retrieval

`GoogleClient.getMessageContent` calls `users.messages.get` with `format=full`, then returns
cleaned in-memory content. The raw MIME payload is discarded before the method returns.

- Multipart trees are walked recursively. Non-calendar attachments are ignored.
- `text/plain` is preferred. HTML is converted with `html-to-text` only when no usable plain
  part exists.
- The first `text/calendar` / `application/ics` part with inline `body.data` is parsed for
  start, end, timezone, location, and meeting URL. Attachment-only calendar parts are skipped
  in M1 (`attachments.get` is not called).
- Quoted replies and common signatures are stripped where the boundary is recognizable.
- Cleaned text is truncated to 12,000 characters.
- Bodies are never written to Postgres, Redis, logs, or error messages.

**Not in M1:** AI calls, extraction schemas, classification, schema migrations, or wiring
`email-process` to download bodies.

## M2: Schemas, grounding and date validation

`TriageV1` (`triage-v1`) and `ExtractionV1` (`extract-v1`) live in `@peepo/shared`. Missing facts
are `null`. `@peepo/core` validates model output in this order: resolve dates, Zod-parse,
ground critical fields, then return `accepted`, `needs_review`, or `invalid`.

- `jobReqId`, `recruiter.email` and `applicationUrl` must appear in the source text.
- `company` must appear in subject, snippet, body or sender name, or match a non-ATS sender domain.
- Relative dates resolve from `receivedAt` in the user's timezone. Dates more than two years
  from `receivedAt` become null.
- Ungrounded critical fields are nulled and the outcome is `needs_review`. Schema failures are
  `invalid`. Issues never include source text.

**Not in M2:** OpenAI client, `email-process` changes, migrations, or status changes.

## M3: AI client and provider integration

`AiClient` in `@peepo/core` exposes `triage` and `extract`. The OpenAI adapter uses Chat
Completions Structured Outputs with JSON Schema generated from `TriageV1` and `ExtractionV1`.
Every response is re-validated; extraction also runs grounding and date checks. A fake
provider is the default and needs no API key.

- `AI_PROVIDER=openai` requires `OPENAI_API_KEY`. Production uses the same rule.
- Defaults: `OPENAI_BASE_URL=https://api.openai.com/v1`, `OPENAI_TRIAGE_MODEL=gpt-5-nano`,
  `OPENAI_EXTRACT_MODEL=gpt-5-mini`.
- Prompts, email content, model responses and API keys are not logged.

**Not in M3:** wiring `email-process`, Gmail full-message fetch in the worker, migrations, or
status changes.

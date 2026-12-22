# Google OAuth testing mode: limits and the weekly reconnect

Status: applies from Phase 2 (Google sign-in, Gmail connect) until Google verification and the
CASA assessment are complete (ARCHITECTURE.md §3, decision D3).

## Why we are in testing mode

Peepo reads email with the `gmail.readonly` scope, which Google classifies as **restricted**.
There is no lighter alternative: `gmail.metadata` is restricted too. An app may only use a
restricted scope with the general public after:

1. brand verification of the consent screen (verified domain, homepage, privacy policy, terms);
2. restricted-scope review (written justification and a demo video);
3. a CASA security assessment, renewed every year.

Until then the Google Cloud OAuth app stays in **Testing** publishing status.

## What testing mode means

| Limit | Effect on Peepo | How we handle it |
|---|---|---|
| **At most 100 test users**, each added by email in the Google Cloud console | Only invited beta users can sign in or connect Gmail. Anyone else gets an "access blocked" error from Google | Beta is invite-only. Adding a tester is a manual console step |
| **"Google hasn't verified this app" warning** on every consent screen | Testers must click *Advanced → Go to Peepo (unsafe)* | The onboarding page explains this before the user starts |
| **Refresh tokens expire after 7 days** for apps in testing that request restricted scopes | Gmail access stops about a week after each connect. Google answers the next token refresh with `invalid_grant` | The weekly reconnect flow below |

These limits disappear once the app is verified and published. Nothing in the code depends on
testing mode; the reconnect flow below is also how revoked access (for example, the user
removing Peepo in their Google account settings) is handled in production.

## The weekly reconnect, from the beta user's side

1. The user connects Gmail. Sync and backfill run normally.
2. About 7 days later, the next token refresh fails with `invalid_grant`.
3. The mailbox switches to `REAUTH_REQUIRED`. Sync stops; nothing is lost. Emails that
   arrive meanwhile stay in Gmail.
4. The mailbox settings page shows a banner: *Gmail access expired. Reconnect to keep tracking.*
   Existing applications stay visible and editable once the dashboard exists.
5. The user clicks **Reconnect** and approves the Google consent screen again (the same
   "unverified app" warning appears).
6. Connect records the history id and runs historical import. After listing drain, Phase 3B
   registers a watch and catches up from the stored checkpoint. Reconnect with a completed
   listing resumes live sync from that cursor. Duplicates stay impossible because emails are
   keyed by Gmail message id.

The user loses no data, only freshness, until they reconnect.

## Engineering requirements (Phase 2–3)

- Treat `invalid_grant` on refresh as **expected**, not as an error: log it at info level with the
  mailbox id only, set `REAUTH_REQUIRED`, stop that mailbox's jobs quietly.
- `GET /me` and `GET /mailboxes` expose the status, so the mailbox settings page can show the banner.
- The reconnect uses the same `GET /mailboxes/gmail/connect` flow. On success, keep the mailbox row
  and its data; only the tokens and status change. Phase 2 does not start a sync.
- Tests cover: refresh → `invalid_grant` → status change, no retries, status in the API response;
  reconnect → status `ACTIVE`. History resume is not part of Phase 2.
- Google verification and the CASA assessment have not been done. The app stays in Testing.

## Operator checklist for the beta

- Add each tester's Google account under *Google Cloud console → APIs & Services → OAuth consent
  screen → Audience → Test users* before inviting them.
- Tell testers to expect the unverified-app warning and a reconnect roughly once a week.
- Do not move the app to "In production" before verification: users outside the test list would
  then see an error for the restricted scope.

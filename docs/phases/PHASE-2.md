# Phase 2: Google sign-in and Gmail connection

> Status: **implemented locally on 2026-12-16**. Deployment smoke (the old Phase 1 step 1.11) is still
> outstanding: this workspace has no Vercel or Railway credentials, so those checks were not run.
> Google verification and the CASA assessment have not been done. The OAuth app stays in Testing.
> See [google-oauth-testing-mode.md](../google-oauth-testing-mode.md).

## Goal

A person can sign in with Google, and separately connect one Gmail mailbox. Sign-in never requests
mailbox access. Tokens are encrypted at rest. The browser never sees them.

**In scope:** Google sign-in, server sessions, `GET /me`, logout, Gmail consent, encrypted token
storage, refresh, disconnect and reconnect, the sign-in and mailbox settings pages.

**Out of scope:** historical import, Gmail watch, Pub/Sub, history sync, classification, extraction,
matching, and the dashboard. Import is Phase 3 Part 1. Watch and history sync are later.

## What landed

- Sign-in requests `openid email profile` only (`access_type=online`, `prompt=select_account`, PKCE).
  The callback is `APP_ORIGIN/api/v1/auth/google/callback`. A new Google account creates a user.
  A returning `sub` updates the profile. An email already owned by a different `sub` is refused
  and the accounts are not merged.
- Sessions are 32-byte tokens. The database stores SHA-256. The cookie is HttpOnly, SameSite=Lax,
  Path=/, and has no Domain. Production names use the `__Host-` prefix. A session lasts 30 days and
  slides only after a day of use. Logout deletes the row and returns 204 even if it was already gone.
- Gmail consent requests only `https://www.googleapis.com/auth/gmail.readonly`, with
  `access_type=offline`, `prompt=consent`, and `include_granted_scopes=true`. A token response that
  does not include that scope is revoked and not stored. The redirect is
  `APP_ORIGIN/api/v1/mailboxes/gmail/callback`.
- One mailbox per user per provider, enforced by `MailboxConnection_userId_provider_key` as well as
  the existing unique `(provider, emailAddress)`. Connecting an address another user owns revokes
  the new grant and redirects with `in_use`. Connecting a different address while the current row
  is active, needs reauth, or is in error redirects with `switch`. A disconnected row may change
  address. Reconnecting the same address updates that row.
- Both tokens are AES-256-GCM with the mailbox id as additional data. They share `tokenKeyVersion`.
  Writing the access token re-encrypts the refresh token in memory so the versions cannot diverge.
  If Google omits a refresh token on a later consent, the stored one is kept. If there is no refresh
  token at all, the grant is revoked and nothing is stored.
- `accessTokenForMailbox` refreshes when the access token is missing or expires within 60 seconds.
  `invalid_grant` sets `REAUTH_REQUIRED`, clears both token columns, records `lastErrorCode`
  `invalid_grant`, logs the mailbox id at info, and does not retry. A ciphertext that will not
  decrypt records `token_unreadable` and the same status. Rate limits and 5xx leave the mailbox
  `ACTIVE` and throw. Disconnect revokes best-effort, then clears the tokens and sets `DISCONNECTED`.
- `GET /me` and the mailbox routes return strict Zod objects with no token fields. Another user's
  mailbox id, and a malformed id, are 404. Unauthenticated JSON routes are 401. The Gmail connect
  URL redirects to `/sign-in` because it is a browser navigation.
- The web app has a public landing page, `/sign-in`, and `/mailboxes`. Next.js proxy
  (`apps/web/proxy.ts`) only checks that a session cookie is present. The API is the authority.
  The settings page shows the name and email, not a Google avatar. `REAUTH_REQUIRED` shows the
  reconnect banner. Failures redirect with a short code; the pages map those codes to fixed copy.

Connect did not set `syncCursor`, start a watch, or import mail in Phase 2. Phase 3A
([PHASE-3A.md](./PHASE-3A.md)) stores the history id and runs historical import. Watch and live
history sync remain Phase 3B.

## Deviations

- Post-login redirect is `/mailboxes`. There is no dashboard or onboarding route yet (2026-12-16).
- The one-mailbox product limit is also a database unique key, dated 2026-12-16. Drop that index
  when a user may connect more than one mailbox. `UNIQUE(provider, emailAddress)` stays.
- Next.js 16 names the request gate `proxy.ts`, not `middleware.ts`. It does the same cookie check.
- `google-auth-library` verifies ID tokens. Token exchange, refresh, revoke, and the Gmail profile
  call use `fetch`, so tests replace Google at the HTTP boundary. `googleapis` is not a dependency.
- Rate limiting stays Phase 8. Deployment smoke stays outstanding until hosting credentials exist.

## Checks

Local, 2026-12-16: API and core unit tests, the auth integration tests against Postgres and Redis
with Google faked only at the client boundary, the mailbox unique-constraint test, lint, and
typecheck. In the browser: the landing page, sign-in, the denied-error message, an unknown error
code staying blank, the unauthenticated `/mailboxes` redirect back to sign-in, and the status page
reaching the API. The mailbox settings screen itself appears only after a session exists. Completing
Google's consent screen was not part of this check.

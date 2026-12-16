import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { OAUTH_MAX_AGE_MS } from '../config/cookies.ts';
import { isZeroKey } from '../crypto/tokens.ts';

/**
 * Signed, short-lived OAuth state for both consents (ARCHITECTURE.md §3).
 *
 * The cookie value is `base64url(json) + "." + base64url(hmac-sha256)`. It holds the PKCE
 * verifier and a random state. The Gmail consent also binds the session's user id, so a login
 * cookie cannot finish a mailbox callback and one user's cookie cannot finish another's.
 * The signature is checked before the JSON is parsed. Nothing in the error text is taken from
 * the cookie.
 */

const STATE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9_-]{43,128}$/;
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAC = /^[A-Za-z0-9_-]{43}$/;
const MAX_SEALED_LENGTH = 4096;

const payloadSchema = z.discriminatedUnion('purpose', [
  z.strictObject({
    v: z.literal(1),
    purpose: z.literal('login'),
    state: z.string().regex(STATE),
    codeVerifier: z.string().regex(VERIFIER),
    exp: z.number().int().positive(),
  }),
  z.strictObject({
    v: z.literal(1),
    purpose: z.literal('gmail'),
    state: z.string().regex(STATE),
    codeVerifier: z.string().regex(VERIFIER),
    exp: z.number().int().positive(),
    userId: z.string().regex(USER_ID),
  }),
]);

export type OAuthStateFields = z.infer<typeof payloadSchema>;

export type OpenedOAuthState =
  | { purpose: 'login'; state: string; codeVerifier: string }
  | { purpose: 'gmail'; state: string; codeVerifier: string; userId: string };

export type ExpectedOAuthState = { purpose: 'login' } | { purpose: 'gmail'; userId: string };

export type OAuthStateReason = 'malformed' | 'bad-signature' | 'expired' | 'purpose' | 'user';

export class OAuthStateError extends Error {
  readonly reason: OAuthStateReason;
  constructor(reason: OAuthStateReason) {
    super('OAuth state rejected');
    this.name = 'OAuthStateError';
    this.reason = reason;
  }
}

export interface IssuedOAuthState {
  sealed: string;
  state: string;
  codeVerifier: string;
  codeChallenge: string;
}

/** PKCE S256 challenge (RFC 7636). Base64url, no padding. */
export function codeChallengeS256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/**
 * Compare the state from the query string with the state from the cookie.
 * Length is capped before any allocation so a huge query value cannot be buffered.
 */
export function oauthStatesMatch(expected: string, presented: string): boolean {
  if (expected.length === 0 || expected.length > 128) return false;
  return sameString(expected, presented);
}

function sameString(expected: string, presented: string): boolean {
  if (presented.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(presented));
}

export function issueOAuthState(
  request: ExpectedOAuthState,
  secret: Buffer,
  now = Date.now(),
): IssuedOAuthState {
  const state = randomBytes(32).toString('base64url');
  const codeVerifier = randomBytes(32).toString('base64url');
  const fields: OAuthStateFields =
    request.purpose === 'login'
      ? { v: 1, purpose: 'login', state, codeVerifier, exp: now + OAUTH_MAX_AGE_MS }
      : {
          v: 1,
          purpose: 'gmail',
          state,
          codeVerifier,
          exp: now + OAUTH_MAX_AGE_MS,
          userId: request.userId,
        };
  return {
    sealed: sealOAuthState(fields, secret),
    state,
    codeVerifier,
    codeChallenge: codeChallengeS256(codeVerifier),
  };
}

export function sealOAuthState(fields: OAuthStateFields, secret: Buffer): string {
  assertSecret(secret);
  const parsed = payloadSchema.safeParse(fields);
  if (!parsed.success) throw new OAuthStateError('malformed');
  const body = Buffer.from(JSON.stringify(parsed.data)).toString('base64url');
  const mac = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function openOAuthState(
  sealed: string,
  secret: Buffer,
  expected: ExpectedOAuthState,
  now = Date.now(),
): OpenedOAuthState {
  assertSecret(secret);
  const payload = readPayload(sealed, secret);
  if (payload.exp <= now) throw new OAuthStateError('expired');
  if (payload.purpose !== expected.purpose) throw new OAuthStateError('purpose');
  if (payload.purpose === 'login') {
    return { purpose: 'login', state: payload.state, codeVerifier: payload.codeVerifier };
  }
  if (expected.purpose !== 'gmail' || !sameString(expected.userId, payload.userId)) {
    throw new OAuthStateError('user');
  }
  return {
    purpose: 'gmail',
    state: payload.state,
    codeVerifier: payload.codeVerifier,
    userId: payload.userId,
  };
}

function readPayload(sealed: string, secret: Buffer): OAuthStateFields {
  if (sealed.length === 0 || sealed.length > MAX_SEALED_LENGTH)
    throw new OAuthStateError('malformed');
  const dot = sealed.indexOf('.');
  if (dot <= 0 || sealed.indexOf('.', dot + 1) !== -1) throw new OAuthStateError('malformed');
  const body = sealed.slice(0, dot);
  const mac = sealed.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(body) || !MAC.test(mac)) {
    throw new OAuthStateError('malformed');
  }
  const actual = Buffer.from(mac, 'base64url');
  const wanted = createHmac('sha256', secret).update(body).digest();
  if (actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) {
    throw new OAuthStateError('bad-signature');
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as unknown;
  } catch {
    throw new OAuthStateError('malformed');
  }
  const parsed = payloadSchema.safeParse(json);
  if (!parsed.success) throw new OAuthStateError('malformed');
  return parsed.data;
}

function assertSecret(secret: Buffer): void {
  if (secret.length !== 32 || isZeroKey(secret)) throw new OAuthStateError('malformed');
}

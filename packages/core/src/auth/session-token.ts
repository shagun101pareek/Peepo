import { createHash, randomBytes } from 'node:crypto';

/**
 * Server-side session tokens (ARCHITECTURE.md §3). The cookie carries the raw token.
 * The database stores only `sha256(token)`, so a leaked `Session` row cannot be replayed.
 */

/** 32 bytes in base64url, without padding. */
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Hex SHA-256 of the exact cookie value, or `null` when it is not a token this process issued.
 * Callers treat `null` as "no session" rather than looking up an attacker-controlled string.
 */
export function hashSessionToken(token: string): string | null {
  if (!SESSION_TOKEN.test(token)) return null;
  return createHash('sha256').update(token).digest('hex');
}

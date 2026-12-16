import { SESSION_MAX_AGE_MS, generateSessionToken, hashSessionToken } from '@peepo/core';
import type { Db } from '@peepo/db';

/** Extend a session that has been used after a day, instead of writing on every request. */
export const SESSION_SLIDE_AFTER_MS = 24 * 60 * 60 * 1000;

export interface SessionDeps {
  db: Db;
  now: () => Date;
}

export async function createSession(
  deps: SessionDeps,
  userId: string,
): Promise<{ token: string; expiresAt: Date }> {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  if (tokenHash === null) throw new Error('session token generator produced an unusable token');
  const now = deps.now();
  const expiresAt = new Date(now.getTime() + SESSION_MAX_AGE_MS);
  await deps.db.session.create({ data: { userId, tokenHash, expiresAt, lastUsedAt: now } });
  return { token, expiresAt };
}

export interface ActiveSession {
  userId: string;
  /** True when the caller should send the session cookie again so the browser clock resets. */
  slid: boolean;
}

/**
 * Resolves a cookie token to a user. Expired and unknown tokens are `undefined`.
 * A session older than a day is extended by 30 days from now.
 */
export async function resolveSession(
  deps: SessionDeps,
  token: string | undefined,
): Promise<ActiveSession | undefined> {
  if (token === undefined) return undefined;
  const tokenHash = hashSessionToken(token);
  if (tokenHash === null) return undefined;
  const now = deps.now();
  const session = await deps.db.session.findUnique({ where: { tokenHash } });
  if (session === null || session.expiresAt <= now) return undefined;
  const idleMs = now.getTime() - session.lastUsedAt.getTime();
  if (idleMs < SESSION_SLIDE_AFTER_MS) return { userId: session.userId, slid: false };
  await deps.db.session.update({
    where: { id: session.id },
    data: { lastUsedAt: now, expiresAt: new Date(now.getTime() + SESSION_MAX_AGE_MS) },
  });
  return { userId: session.userId, slid: true };
}

/** Deletes the session for this cookie. Missing and already-deleted sessions are a no-op. */
export async function revokeSession(deps: SessionDeps, token: string | undefined): Promise<void> {
  if (token === undefined) return;
  const tokenHash = hashSessionToken(token);
  if (tokenHash === null) return;
  await deps.db.session.deleteMany({ where: { tokenHash } });
}

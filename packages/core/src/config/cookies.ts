/**
 * Cookie settings for decision D2 (ARCHITECTURE.md §3).
 *
 * In production the cookie names carry the `__Host-` prefix. Browsers only accept such a cookie if
 * it is `Secure`, has `Path=/` and has NO `Domain` attribute, which binds it to exactly the app
 * origin. This module never produces a `domain` option, and `assertCookieCompliant` checks
 * the prefix rules before any cookie is set.
 */

export const SESSION_COOKIE = 'peepo_session';
export const OAUTH_COOKIE = 'peepo_oauth';

export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const OAUTH_MAX_AGE_MS = 10 * 60 * 1000;

/** Shape compatible with Express's `res.cookie` options. `domain` is intentionally absent. */
export interface SecureCookieOptions {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  path: '/';
  maxAge: number;
  signed?: boolean;
}

export function cookieName(base: string, secure: boolean): string {
  return secure ? `__Host-${base}` : base;
}

export function cookieOptions(secure: boolean, maxAgeMs: number): SecureCookieOptions {
  return {
    httpOnly: true,
    secure,
    // Lax, not Strict: the redirect back from Google is a cross-site top-level navigation and
    // must carry the OAuth state cookie. Lax still withholds the cookie on cross-site POSTs.
    sameSite: 'lax',
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function sessionCookie(secure: boolean) {
  return {
    name: cookieName(SESSION_COOKIE, secure),
    options: cookieOptions(secure, SESSION_MAX_AGE_MS),
  };
}

export function oauthStateCookie(secure: boolean) {
  return {
    name: cookieName(OAUTH_COOKIE, secure),
    options: { ...cookieOptions(secure, OAUTH_MAX_AGE_MS), signed: true },
  };
}

/** Throws if the name/options pair would be rejected by browsers or would weaken the D2 rules. */
export function assertCookieCompliant(name: string, options: Record<string, unknown>): void {
  if ('domain' in options && options['domain'] !== undefined) {
    throw new Error(`cookie ${name}: Domain attribute is not allowed`);
  }
  if (options['httpOnly'] !== true) throw new Error(`cookie ${name}: must be HttpOnly`);
  if (options['sameSite'] !== 'lax') throw new Error(`cookie ${name}: SameSite must be Lax`);
  if (name.startsWith('__Host-')) {
    if (options['secure'] !== true) throw new Error(`cookie ${name}: __Host- requires Secure`);
    if (options['path'] !== '/') throw new Error(`cookie ${name}: __Host- requires Path=/`);
  } else if (options['secure'] === true) {
    // A secure cookie without the prefix means the naming and security settings have diverged.
    throw new Error(`cookie ${name}: secure cookies must use the __Host- prefix`);
  }
}

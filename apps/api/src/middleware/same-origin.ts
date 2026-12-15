import type { RequestHandler } from 'express';
import { forbidden } from '@peepo/core';

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/**
 * CSRF defence for the browser API (decision D2, ARCHITECTURE.md §3).
 *
 * Every state-changing request must carry `Origin` equal to APP_ORIGIN, compared as an exact
 * string. A missing Origin is refused too: all browsers we support send Origin on non-GET
 * requests, and the API has no non-browser clients under /api/v1 (Pub/Sub and internal ops use
 * other paths). `Referer` is not used as a fallback because it can be stripped or truncated by
 * Referrer-Policy.
 *
 * Origin is a forbidden header name: page scripts cannot set it, so a cross-site page cannot
 * forge it. Combined with SameSite=Lax cookies, this blocks cross-site form posts and fetches.
 */
export function requireSameOrigin(appOrigin: string): RequestHandler {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }
    if (req.get('origin') !== appOrigin) {
      next(forbidden('Cross-origin request refused'));
      return;
    }
    next();
  };
}

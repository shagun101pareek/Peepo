import type { RequestHandler } from 'express';
import { unauthenticated } from '@peepo/core';
import type { Db } from '@peepo/db';
import { readCookie, sessionCookieName, setSessionCookie } from '../auth/cookies.ts';
import { resolveSession } from '../auth/sessions.ts';

declare global {
  // Express merges this interface into Request. Declaration merging requires a namespace.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

/** Requires a live session. A session idle for more than a day is extended and the cookie reset. */
export function requireUser(deps: { db: Db; secure: boolean; now: () => Date }): RequestHandler {
  return (req, res, next) => {
    void resolveSession(
      { db: deps.db, now: deps.now },
      readCookie(req, sessionCookieName(deps.secure)),
    )
      .then((session) => {
        if (session === undefined) {
          next(unauthenticated());
          return;
        }
        if (session.slid) {
          const token = readCookie(req, sessionCookieName(deps.secure));
          if (token !== undefined) setSessionCookie(res, deps.secure, token);
        }
        req.userId = session.userId;
        next();
      })
      .catch(next);
  };
}

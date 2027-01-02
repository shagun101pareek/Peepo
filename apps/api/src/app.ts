import express, { type Express } from 'express';
import helmet from 'helmet';
import type { ApiEnv, Logger, TokenKeyring } from '@peepo/core';
import type { Db } from '@peepo/db';
import type { Redis } from 'ioredis';
import type { GoogleClient } from './google/client.ts';
import { requireUser } from './middleware/auth.ts';
import { errorHandler, notFoundHandler } from './middleware/errors.ts';
import { requestContext } from './middleware/request-context.ts';
import { requireSameOrigin } from './middleware/same-origin.ts';
import type { ApiQueues } from './queues.ts';
import { applicationRouter } from './routes/applications.ts';
import { authRouter, gmailConnectRouter, type AuthRouteDeps } from './routes/auth.ts';
import { healthRouter } from './routes/health.ts';
import { mailboxRouter } from './routes/mailboxes.ts';
import { meRouter } from './routes/me.ts';
import { reviewRouter } from './routes/reviews.ts';
import { metaRouter } from './routes/meta.ts';
import { gmailWebhookRouter } from './routes/webhooks.ts';
import type { PubSubOidcVerifier } from './webhooks/oidc.ts';

export const JSON_BODY_LIMIT = '100kb';

export interface AppDeps {
  env: Pick<
    ApiEnv,
    | 'APP_ORIGIN'
    | 'TRUST_PROXY_HOPS'
    | 'GIT_COMMIT'
    | 'COOKIE_SECURE'
    | 'GOOGLE_CLIENT_ID'
    | 'BACKFILL_DAYS'
    | 'BACKFILL_MODE'
  >;
  logger: Logger;
  db: Db;
  redis: Redis;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  oauthSecret: Buffer;
  queues?: ApiQueues;
  webhookVerifier?: PubSubOidcVerifier;
  now?: () => Date;
}

/**
 * Trust exactly `hops` reverse proxies for X-Forwarded-For / -Proto. With 0, forwarded headers
 * are ignored entirely. `true` is never used: it would take the client-supplied left-most
 * X-Forwarded-For entry as the client IP, which anyone can spoof.
 */
export function configureTrustProxy(app: Express, hops: number): void {
  app.set('trust proxy', hops === 0 ? false : hops);
}

export function createApp({
  env,
  logger,
  db,
  redis,
  google,
  tokenKeys,
  oauthSecret,
  queues,
  webhookVerifier,
  now,
}: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  configureTrustProxy(app, env.TRUST_PROXY_HOPS);
  const clock = now ?? (() => new Date());
  const mailboxDeps = {
    db,
    google,
    tokenKeys,
    logger,
    now: clock,
    queues,
    backfillDays: env.BACKFILL_DAYS,
    backfillMode: env.BACKFILL_MODE,
  };
  const authDeps: AuthRouteDeps = {
    db,
    google,
    tokenKeys,
    oauthSecret,
    clientId: env.GOOGLE_CLIENT_ID,
    appOrigin: env.APP_ORIGIN,
    secure: env.COOKIE_SECURE,
    logger,
    now: clock,
    mailboxDeps,
  };

  // Order matters (PHASE-1.md §1.6). No CORS middleware: the browser reaches the API only
  // through the same-origin /api rewrite, so cross-origin reads must stay blocked (D2).
  app.use(requestContext(logger));
  app.use(helmet());
  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use('/api/v1', requireSameOrigin(env.APP_ORIGIN));

  app.use(healthRouter({ db, redis, logger }));
  app.use(
    gmailWebhookRouter({
      db,
      logger,
      queues,
      verifier: webhookVerifier,
      now: clock,
    }),
  );
  app.use('/api/v1', metaRouter(env.GIT_COMMIT));
  app.use('/api/v1/auth', authRouter(authDeps));
  // Gmail consent is mounted before `/:id`, and it redirects instead of returning a 401 JSON body.
  app.use('/api/v1/mailboxes', gmailConnectRouter(authDeps));
  app.use(
    '/api/v1/mailboxes',
    requireUser({ db, secure: env.COOKIE_SECURE, now: clock }),
    mailboxRouter(mailboxDeps),
  );
  app.use('/api/v1/me', requireUser({ db, secure: env.COOKIE_SECURE, now: clock }), meRouter(db));
  app.use(
    '/api/v1/reviews',
    requireUser({ db, secure: env.COOKIE_SECURE, now: clock }),
    reviewRouter(db, clock),
  );
  app.use(
    '/api/v1/applications',
    requireUser({ db, secure: env.COOKIE_SECURE, now: clock }),
    applicationRouter(db, clock),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

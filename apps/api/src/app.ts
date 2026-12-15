import express, { type Express } from 'express';
import helmet from 'helmet';
import type { ApiEnv, Logger } from '@peepo/core';
import type { Db } from '@peepo/db';
import type { Redis } from 'ioredis';
import { errorHandler, notFoundHandler } from './middleware/errors.ts';
import { requestContext } from './middleware/request-context.ts';
import { requireSameOrigin } from './middleware/same-origin.ts';
import { healthRouter } from './routes/health.ts';
import { metaRouter } from './routes/meta.ts';

export const JSON_BODY_LIMIT = '100kb';

export interface AppDeps {
  env: Pick<ApiEnv, 'APP_ORIGIN' | 'TRUST_PROXY_HOPS' | 'GIT_COMMIT'>;
  logger: Logger;
  db: Db;
  redis: Redis;
}

/**
 * Trust exactly `hops` reverse proxies for X-Forwarded-For / -Proto. With 0, forwarded headers
 * are ignored entirely. `true` is never used: it would take the client-supplied left-most
 * X-Forwarded-For entry as the client IP, which anyone can spoof.
 */
export function configureTrustProxy(app: Express, hops: number): void {
  app.set('trust proxy', hops === 0 ? false : hops);
}

export function createApp({ env, logger, db, redis }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  configureTrustProxy(app, env.TRUST_PROXY_HOPS);

  // Order matters (PHASE-1.md §1.6). No CORS middleware: the browser reaches the API only
  // through the same-origin /api rewrite, so cross-origin reads must stay blocked (D2).
  app.use(requestContext(logger));
  app.use(helmet());
  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use('/api/v1', requireSameOrigin(env.APP_ORIGIN));

  app.use(healthRouter({ db, redis, logger }));
  app.use('/api/v1', metaRouter(env.GIT_COMMIT));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

import { Router } from 'express';
import { AppError, type Logger } from '@peepo/core';
import type { Db } from '@peepo/db';
import type { Redis } from 'ioredis';

export const READY_CHECK_TIMEOUT_MS = 2_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} check timed out after ${String(ms)}ms`));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

export interface HealthDeps {
  db: Db;
  redis: Redis;
  logger: Logger;
  timeoutMs?: number;
}

/**
 * Health endpoints, served on the Railway domain (not under /api/v1).
 * - live: the process is up and the event loop answers. Never touches dependencies, so a
 *   database outage does not make the platform restart healthy containers.
 * - ready: Postgres and Redis both answer within the timeout. Failures return 503 with no
 *   detail in the body; which dependency failed is logged server-side.
 */
export function healthRouter({
  db,
  redis,
  logger,
  timeoutMs = READY_CHECK_TIMEOUT_MS,
}: HealthDeps) {
  const router = Router();

  router.get('/health/live', (_req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/health/ready', async (_req, res) => {
    const [database, cache] = await Promise.allSettled([
      withTimeout(db.$queryRaw`SELECT 1`, timeoutMs, 'database'),
      withTimeout(redis.ping(), timeoutMs, 'redis'),
    ]);
    if (database.status === 'fulfilled' && cache.status === 'fulfilled') {
      res.json({ status: 'ok' });
      return;
    }
    logger.warn(
      { database: database.status === 'fulfilled', redis: cache.status === 'fulfilled' },
      'readiness check failed',
    );
    throw new AppError('SERVICE_UNAVAILABLE', 'Service not ready');
  });

  return router;
}

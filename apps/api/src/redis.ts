import { Redis } from 'ioredis';
import type { Logger } from '@peepo/core';

/**
 * The API's Redis connection (readiness checks now; rate limiting in a later phase).
 *
 * Commands fail fast instead of queueing while Redis is unreachable: an HTTP request must never
 * hang waiting for a reconnect. ioredis keeps reconnecting in the background.
 */
export function createRedis(url: string, logger: Logger): Redis {
  const redis = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: 2_000,
    // Reconnect with capped backoff, forever. Readiness reports 503 until it is back.
    retryStrategy: (attempt) => Math.min(attempt * 200, 5_000),
  });

  // Log state transitions only, not every failed reconnect attempt.
  let healthy = true;
  redis.on('error', (err: Error & { code?: string }) => {
    if (!healthy) return;
    healthy = false;
    logger.warn({ errCode: err.code ?? 'UNKNOWN' }, 'redis connection lost');
  });
  redis.on('ready', () => {
    if (healthy) return;
    healthy = true;
    logger.info('redis connection restored');
  });
  return redis;
}

/** QUIT when connected (lets pending replies arrive); otherwise just stop reconnecting. */
export async function closeRedis(redis: Redis): Promise<void> {
  if (redis.status === 'ready') {
    await redis.quit();
    return;
  }
  redis.disconnect();
}

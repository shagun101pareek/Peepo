import { createServer, type AddressInfo, type Server } from 'node:net';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient, type Db } from '@peepo/db';
import type { Redis } from 'ioredis';
import { createApp } from '../src/app.ts';
import { closeRedis, createRedis } from '../src/redis.ts';
import { healthRouter } from '../src/routes/health.ts';
import { errorHandler } from '../src/middleware/errors.ts';
import { requestContext } from '../src/middleware/request-context.ts';
import {
  APP_ORIGIN,
  authMaterial,
  captureLogger,
  integrationEnv,
  tcpProxy,
  unusedGoogle,
  waitFor,
} from './support.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const material = authMaterial();
const env = {
  APP_ORIGIN,
  TRUST_PROXY_HOPS: 0,
  GIT_COMMIT: undefined,
  COOKIE_SECURE: false,
  GOOGLE_CLIENT_ID: material.clientId,
  BACKFILL_DAYS: 60 as const,
  BACKFILL_MODE: 'full' as const,
};
const NOT_READY = { error: { code: 'SERVICE_UNAVAILABLE', message: 'Service not ready' } };

function appWith(deps: {
  logger: ReturnType<typeof captureLogger>['logger'];
  db: Db;
  redis: Redis;
}) {
  return createApp({
    env,
    ...deps,
    google: unusedGoogle(),
    tokenKeys: material.tokenKeys,
    oauthSecret: material.oauthSecret,
  });
}

describe('GET /health/ready against real Postgres and Redis', () => {
  const db = createPrismaClient({ databaseUrl, maxConnections: 2 });
  afterAll(() => db.$disconnect());

  it('returns 200 when both are reachable', async () => {
    const { logger } = captureLogger();
    const redis = createRedis(redisUrl, logger);
    try {
      await waitFor(() => redis.status === 'ready');
      const res = await request(appWith({ logger, db, redis })).get('/health/ready');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
    } finally {
      await closeRedis(redis);
    }
  });

  it('returns 503 when Redis goes down, and 200 again once it is back', async () => {
    const { logger, output } = captureLogger();
    const proxy = await tcpProxy(redisUrl);
    const redis = createRedis(proxy.url, logger);
    try {
      const app = appWith({ logger, db, redis });
      await waitFor(() => redis.status === 'ready');
      expect((await request(app).get('/health/ready')).status).toBe(200);

      await proxy.stop();
      const down = await request(app).get('/health/ready');
      expect(down.status).toBe(503);
      expect(down.body).toEqual(NOT_READY); // no detail about which dependency failed
      expect(output()).toContain('"database":true,"redis":false');
    } finally {
      await closeRedis(redis);
    }
  });

  it('returns 503 when the database is unreachable', async () => {
    const { logger, output } = captureLogger();
    const redis = createRedis(redisUrl, logger);
    const deadDb = createPrismaClient({ databaseUrl: 'postgresql://peepo@127.0.0.1:1/peepo' });
    try {
      await waitFor(() => redis.status === 'ready');
      const res = await request(appWith({ logger, db: deadDb, redis })).get('/health/ready');
      expect(res.status).toBe(503);
      expect(res.body).toEqual(NOT_READY);
      expect(output()).toContain('"database":false,"redis":true');
    } finally {
      await closeRedis(redis);
      await deadDb.$disconnect();
    }
  });

  describe('a dependency that accepts connections but never answers', () => {
    let blackHole: Server;
    let port = 0;
    beforeAll(async () => {
      blackHole = createServer(() => undefined); // accepts the socket, never replies
      await new Promise<void>((resolve) => blackHole.listen(0, '127.0.0.1', resolve));
      port = (blackHole.address() as AddressInfo).port;
    });
    afterAll(async () => {
      blackHole.close();
    });

    it('returns 503 within the check timeout instead of hanging', async () => {
      const { logger } = captureLogger();
      const redis = createRedis(redisUrl, logger);
      const hungDb = createPrismaClient({
        databaseUrl: `postgresql://peepo@127.0.0.1:${String(port)}/peepo`,
      });
      try {
        await waitFor(() => redis.status === 'ready');
        const app = express();
        app.use(requestContext(logger));
        app.use(healthRouter({ db: hungDb, redis, logger, timeoutMs: 300 }));
        app.use(errorHandler);
        const started = Date.now();
        const res = await request(app).get('/health/ready');
        expect(res.status).toBe(503);
        expect(Date.now() - started).toBeLessThan(2_000);
      } finally {
        await closeRedis(redis);
        void hungDb.$disconnect();
      }
    });
  });
});

import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Redis } from 'ioredis';
import { createPrismaClient } from '@peepo/db';
import { ErrorEnvelope, MetaResponse } from '@peepo/shared';
import { createApp } from '../src/app.ts';
import { APP_ORIGIN, authMaterial, captureLogger, unusedGoogle } from './support.ts';

/**
 * HTTP behaviour that does not depend on Postgres or Redis. The clients are real but never
 * connect: lazyConnect, and no route used here issues a query. Readiness is covered by
 * health.int.test.ts against real services.
 */
const db = createPrismaClient({ databaseUrl: 'postgresql://unused@127.0.0.1:1/unused' });
const redis = new Redis({ lazyConnect: true });
const material = authMaterial();
const env = {
  APP_ORIGIN,
  TRUST_PROXY_HOPS: 0,
  GIT_COMMIT: 'abc1234',
  COOKIE_SECURE: false,
  GOOGLE_CLIENT_ID: material.clientId,
  BACKFILL_DAYS: 60 as const,
  BACKFILL_MODE: 'full' as const,
};

function build() {
  const { logger, output } = captureLogger();
  return {
    app: createApp({
      env,
      logger,
      db,
      redis,
      google: unusedGoogle(),
      tokenKeys: material.tokenKeys,
      oauthSecret: material.oauthSecret,
    }),
    output,
  };
}

afterAll(async () => {
  redis.disconnect();
  await db.$disconnect();
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('routing and envelopes', () => {
  it('answers liveness without touching dependencies', async () => {
    const res = await request(build().app).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('serves meta with version and commit', async () => {
    const res = await request(build().app).get('/api/v1/meta');
    expect(res.status).toBe(200);
    expect(MetaResponse.parse(res.body)).toEqual({
      service: 'api',
      version: '0.1.0',
      commit: 'abc1234',
    });
  });

  it('returns the 404 envelope for unknown routes', async () => {
    const res = await request(build().app).get('/nope');
    expect(res.status).toBe(404);
    expect(ErrorEnvelope.parse(res.body)).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route not found' },
    });
  });

  it('generates its own request id and ignores a client-supplied one', async () => {
    const res = await request(build().app).get('/health/live').set('X-Request-Id', 'evil-id');
    expect(res.headers['x-request-id']).toMatch(UUID);
  });
});

describe('request bodies', () => {
  const post = (app: ReturnType<typeof build>['app']) =>
    request(app).post('/api/v1/meta').set('Origin', APP_ORIGIN).type('json');

  it('rejects malformed JSON with VALIDATION_ERROR', async () => {
    const res = await post(build().app).send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects bodies over 100 kb with PAYLOAD_TOO_LARGE', async () => {
    const res = await post(build().app).send(JSON.stringify({ x: 'a'.repeat(101 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('same-origin check (CSRF, D2)', () => {
  it('refuses a state-changing request from a foreign origin', async () => {
    const res = await request(build().app)
      .post('/api/v1/meta')
      .set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      error: { code: 'FORBIDDEN', message: 'Cross-origin request refused' },
    });
  });

  it('refuses a state-changing request with no Origin header', async () => {
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await request(build().app)[method]('/api/v1/anything');
      expect(res.status).toBe(403);
    }
  });

  it('refuses near-miss origins (exact string match only)', async () => {
    for (const origin of [
      'http://localhost:3000.evil.example',
      'http://localhost:3001',
      'https://localhost:3000',
      'http://localhost:3000/',
      'null',
    ]) {
      const res = await request(build().app).post('/api/v1/meta').set('Origin', origin);
      expect(res.status, origin).toBe(403);
    }
  });

  it('lets a same-origin request through to routing', async () => {
    const res = await request(build().app).post('/api/v1/meta').set('Origin', APP_ORIGIN);
    expect(res.status).toBe(404); // passes the check; there is simply no POST route
  });

  it('does not apply to GET requests or to paths outside /api/v1', async () => {
    const app = build().app;
    expect(
      (await request(app).get('/api/v1/meta').set('Origin', 'https://evil.example')).status,
    ).toBe(200);
    expect((await request(app).post('/health/live')).status).toBe(404);
  });
});

describe('response headers', () => {
  it('sends no CORS headers, even to a preflight from another origin', async () => {
    const app = build().app;
    const responses = [
      await request(app).get('/api/v1/meta').set('Origin', 'https://evil.example'),
      await request(app)
        .options('/api/v1/meta')
        .set('Origin', 'https://evil.example')
        .set('Access-Control-Request-Method', 'POST'),
    ];
    for (const res of responses) {
      const cors = Object.keys(res.headers).filter((h) => h.startsWith('access-control-'));
      expect(cors).toEqual([]);
    }
  });

  it('sends helmet security headers and hides the framework', async () => {
    const res = await request(build().app).get('/api/v1/meta');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('request logging', () => {
  it('logs method, path and status, but never query strings, cookies or auth headers', async () => {
    const { app, output } = build();
    await request(app)
      .get('/api/v1/meta?code=4%2F0AQSecretOAuthCode&state=s3cr3t')
      .set('Cookie', '__Host-peepo_session=sessiontoken123')
      .set('Authorization', 'Bearer ya29.secret');
    const out = output();
    for (const secret of ['SecretOAuthCode', 's3cr3t', 'sessiontoken123', 'ya29.secret']) {
      expect(out).not.toContain(secret);
    }
    const line = JSON.parse(out.trim().split('\n').at(-1)!) as {
      req: { method: string; path: string; id: string };
      res: { statusCode: number };
    };
    expect(line.req).toMatchObject({ method: 'GET', path: '/api/v1/meta' });
    expect(line.req.id).toMatch(UUID);
    expect(line.res.statusCode).toBe(200);
  });

  it('does not log liveness probes', async () => {
    const { app, output } = build();
    await request(app).get('/health/live');
    expect(output()).toBe('');
  });
});

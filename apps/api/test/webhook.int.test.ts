import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mailboxSyncJobId } from '@peepo/core';
import { createPrismaClient } from '@peepo/db';
import { createApp } from '../src/app.ts';
import { createApiQueues } from '../src/queues.ts';
import { closeRedis, createRedis } from '../src/redis.ts';
import { APP_ORIGIN, authMaterial, captureLogger, integrationEnv } from './support.ts';
import { unusedGoogle } from './support.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const db = createPrismaClient({ databaseUrl, maxConnections: 2 });
const material = authMaterial();
const NOW = new Date('2026-06-01T12:00:00.000Z');

function encode(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

describe('POST /webhooks/gmail', () => {
  const { logger } = captureLogger();
  const redis = createRedis(redisUrl, logger);
  const queues = createApiQueues(redisUrl, `wh-${randomUUID()}`);

  beforeEach(async () => {
    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    await queues.mailboxSync.obliterate({ force: true });
  });

  afterAll(async () => {
    await queues.mailboxSync.obliterate({ force: true });
    await queues.close();
    await closeRedis(redis);
    await db.$disconnect();
  });

  function build(verifier?: { verify(token: string): Promise<void> }) {
    return createApp({
      env: {
        APP_ORIGIN,
        TRUST_PROXY_HOPS: 0,
        GIT_COMMIT: 'test',
        COOKIE_SECURE: false,
        GOOGLE_CLIENT_ID: material.clientId,
        BACKFILL_DAYS: 60,
        BACKFILL_MODE: 'full',
      },
      logger,
      db,
      redis,
      google: unusedGoogle(),
      tokenKeys: material.tokenKeys,
      oauthSecret: material.oauthSecret,
      queues,
      webhookVerifier: verifier,
      now: () => NOW,
    });
  }

  async function seedMailbox(status: 'ACTIVE' | 'DISCONNECTED' = 'ACTIVE', drained = true) {
    const user = await db.user.create({
      data: { email: `u-${randomUUID()}@test.invalid`, googleSubject: randomUUID() },
    });
    return db.mailboxConnection.create({
      data: {
        userId: user.id,
        provider: 'GMAIL',
        emailAddress: 'ada@gmail.com',
        status,
        scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
        syncCursor: '100',
        backfillCompletedAt: drained ? NOW : null,
        backfillPass: drained ? null : 'A',
      },
    });
  }

  const verifier = {
    async verify(token: string) {
      if (token !== 'good-token') throw new Error('bad token');
    },
  };

  it('accepts a verified notification, ignores payload historyId, and enqueues one sync', async () => {
    const mailbox = await seedMailbox();
    const app = build(verifier);
    const body = {
      message: {
        data: encode({ emailAddress: 'Ada@Gmail.com', historyId: '999999' }),
        messageId: '1',
      },
      subscription: 'projects/p/subscriptions/s',
    };
    const first = await request(app)
      .post('/webhooks/gmail')
      .set('Authorization', 'Bearer good-token')
      .send(body);
    expect(first.status).toBe(204);
    const second = await request(app)
      .post('/webhooks/gmail')
      .set('Authorization', 'Bearer good-token')
      .send(body);
    expect(second.status).toBe(204);

    const row = await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } });
    expect(row.syncCursor).toBe('100');
    expect(row.syncRequestedAt?.toISOString()).toBe(NOW.toISOString());
    const job = await queues.mailboxSync.getJob(mailboxSyncJobId(mailbox.id));
    expect(job).toBeDefined();
    const waiting = await queues.mailboxSync.getJobs(['waiting', 'delayed', 'active']);
    expect(waiting).toHaveLength(1);
  });

  it('rejects a bad token and drops unknown or inactive mailboxes with 204', async () => {
    const app = build(verifier);
    expect((await request(app).post('/webhooks/gmail').send({})).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/webhooks/gmail')
          .set('Authorization', 'Bearer bad')
          .send({ message: { data: encode({ emailAddress: 'ada@gmail.com', historyId: '1' }) } })
      ).status,
    ).toBe(401);

    await seedMailbox('DISCONNECTED');
    const dropped = await request(app)
      .post('/webhooks/gmail')
      .set('Authorization', 'Bearer good-token')
      .send({ message: { data: encode({ emailAddress: 'ada@gmail.com', historyId: '1' }) } });
    expect(dropped.status).toBe(204);
    expect(await queues.mailboxSync.getJobs(['waiting', 'delayed'])).toHaveLength(0);

    await db.mailboxConnection.deleteMany();
    await seedMailbox('ACTIVE', false);
    const listing = await request(app)
      .post('/webhooks/gmail')
      .set('Authorization', 'Bearer good-token')
      .send({ message: { data: encode({ emailAddress: 'ada@gmail.com', historyId: '1' }) } });
    expect(listing.status).toBe(204);
    expect(await queues.mailboxSync.getJobs(['waiting', 'delayed'])).toHaveLength(0);
  });
});

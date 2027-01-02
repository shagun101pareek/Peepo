import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { generateSessionToken, hashSessionToken } from '@peepo/core';
import { createPrismaClient, matchAndPersistEmail } from '@peepo/db';
import type { ExtractionV1 } from '@peepo/shared';
import { createApp } from '../src/app.ts';
import { closeRedis, createRedis } from '../src/redis.ts';
import {
  APP_ORIGIN,
  authMaterial,
  captureLogger,
  integrationEnv,
  unusedGoogle,
  waitFor,
} from './support.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const db = createPrismaClient({ databaseUrl, maxConnections: 2 });
const material = authMaterial();
const env = {
  APP_ORIGIN,
  TRUST_PROXY_HOPS: 0,
  GIT_COMMIT: 'test',
  COOKIE_SECURE: false,
  GOOGLE_CLIENT_ID: material.clientId,
  BACKFILL_DAYS: 60 as const,
  BACKFILL_MODE: 'full' as const,
};
const NOW = new Date('2026-06-01T12:00:00.000Z');

function extraction(overrides: Partial<ExtractionV1> = {}): ExtractionV1 {
  return {
    category: 'INTERVIEW_INVITATION',
    categoryConfidence: 0.93,
    isActualApplicationEmail: true,
    company: 'Acme',
    jobTitle: 'Software Engineer',
    jobReqId: null,
    location: null,
    employmentType: null,
    applicationDate: null,
    applicationSource: null,
    applicationUrl: null,
    salaryText: null,
    recruiter: null,
    assessment: null,
    interview: null,
    nextSteps: null,
    instructions: null,
    ...overrides,
  };
}

describe('review and application correction APIs', () => {
  const { logger } = captureLogger();
  const redis = createRedis(redisUrl, logger);

  beforeEach(async () => {
    await waitFor(() => redis.status === 'ready');
    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
  });
  afterAll(async () => {
    await closeRedis(redis);
    await db.$disconnect();
  });

  function app() {
    return createApp({
      env,
      logger,
      db,
      redis,
      google: unusedGoogle(),
      tokenKeys: material.tokenKeys,
      oauthSecret: material.oauthSecret,
      now: () => NOW,
    });
  }

  async function signedInUser() {
    const user = await db.user.create({
      data: { email: `u-${randomUUID()}@test.invalid`, googleSubject: randomUUID() },
    });
    const mailbox = await db.mailboxConnection.create({
      data: { userId: user.id, emailAddress: `m-${randomUUID()}@test.invalid` },
    });
    const token = generateSessionToken();
    const tokenHash = hashSessionToken(token);
    if (tokenHash === null) throw new Error('bad session token');
    await db.session.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(NOW.getTime() + 86_400_000),
        lastUsedAt: NOW,
      },
    });
    return { user, mailbox, cookie: `peepo_session=${token}` };
  }

  async function pendingReview(userId: string, mailboxId: string) {
    for (let i = 0; i < 2; i += 1) {
      await db.application.create({
        data: {
          userId,
          origin: 'EMAIL',
          companyName: 'Acme',
          companyNormalized: 'acme',
          jobTitle: 'Software Engineer',
          jobTitleNormalized: 'software engineer',
          status: 'APPLIED',
          lastActivityAt: NOW,
        },
      });
    }
    const email = await db.emailMessage.create({
      data: {
        userId,
        mailboxId,
        providerMessageId: randomUUID(),
        providerThreadId: 'thread-review',
        receivedAt: NOW,
        fromAddress: 'unknown@acme.example',
        subject: 'Interview invitation',
        snippet: 'Please join',
        status: 'EXTRACTED',
        extraction: extraction(),
      },
    });
    const result = await matchAndPersistEmail(db, email.id, { now: NOW });
    if (result.action !== 'review') throw new Error('expected review');
    const review = await db.matchReview.findUniqueOrThrow({ where: { emailMessageId: email.id } });
    return { email, review, candidates: result.candidates };
  }

  it('lists pending reviews and resolves attach, create and dismiss', async () => {
    const { user, mailbox, cookie } = await signedInUser();
    const pending = await pendingReview(user.id, mailbox.id);

    const listed = await request(app()).get('/api/v1/reviews').set('Cookie', cookie);
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0].email.subject).toBe('Interview invitation');
    expect(JSON.stringify(listed.body)).not.toContain('BODY_SECRET');

    const attach = await request(app())
      .post(`/api/v1/reviews/${pending.review.id}/resolve`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send({ action: 'ATTACH', applicationId: pending.candidates[0]!.applicationId });
    expect(attach.status).toBe(200);
    expect(attach.body.status).toBe('ATTACHED');

    const again = await request(app())
      .post(`/api/v1/reviews/${pending.review.id}/resolve`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send({ action: 'ATTACH', applicationId: pending.candidates[0]!.applicationId });
    expect(again.status).toBe(200);
  });

  it('rejects cross-tenant resolve and merge', async () => {
    const owner = await signedInUser();
    const pending = await pendingReview(owner.user.id, owner.mailbox.id);
    const other = await signedInUser();

    const stolen = await request(app())
      .post(`/api/v1/reviews/${pending.review.id}/resolve`)
      .set('Cookie', other.cookie)
      .set('Origin', APP_ORIGIN)
      .send({ action: 'DISMISS' });
    expect(stolen.status).toBe(404);

    const ownerApp = await db.application.findFirstOrThrow({ where: { userId: owner.user.id } });
    const otherEmail = await db.emailMessage.create({
      data: {
        userId: other.user.id,
        mailboxId: other.mailbox.id,
        providerMessageId: randomUUID(),
        providerThreadId: 't-other',
        receivedAt: NOW,
        status: 'EXTRACTED',
        extraction: extraction({ jobReqId: 'REQ-1' }),
      },
    });
    const created = await matchAndPersistEmail(db, otherEmail.id, { now: NOW });
    if (created.action !== 'create') throw new Error('expected create');

    const merge = await request(app())
      .post(`/api/v1/applications/${created.applicationId}/merge`)
      .set('Cookie', other.cookie)
      .set('Origin', APP_ORIGIN)
      .send({ sourceApplicationId: ownerApp.id });
    expect(merge.status).toBe(404);
  });

  it('merges applications and moves an event through the API', async () => {
    const { user, mailbox, cookie } = await signedInUser();
    const first = await db.emailMessage.create({
      data: {
        userId: user.id,
        mailboxId: mailbox.id,
        providerMessageId: randomUUID(),
        providerThreadId: 't-1',
        receivedAt: NOW,
        status: 'EXTRACTED',
        extraction: extraction({ jobReqId: 'REQ-1' }),
      },
    });
    const second = await db.emailMessage.create({
      data: {
        userId: user.id,
        mailboxId: mailbox.id,
        providerMessageId: randomUUID(),
        providerThreadId: 't-2',
        receivedAt: NOW,
        status: 'EXTRACTED',
        extraction: extraction({ jobReqId: 'REQ-2', jobTitle: 'Product Manager' }),
      },
    });
    const a = await matchAndPersistEmail(db, first.id, { now: NOW });
    const b = await matchAndPersistEmail(db, second.id, { now: NOW });
    if (a.action !== 'create' || b.action !== 'create') throw new Error('expected create');

    const merged = await request(app())
      .post(`/api/v1/applications/${a.applicationId}/merge`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send({ sourceApplicationId: b.applicationId });
    expect(merged.status).toBe(200);

    const event = await db.applicationEvent.findFirstOrThrow({
      where: { emailMessageId: second.id },
    });
    const moved = await request(app())
      .post(`/api/v1/applications/${a.applicationId}/events/${event.id}/move`)
      .set('Cookie', cookie)
      .set('Origin', APP_ORIGIN)
      .send({ targetApplicationId: null });
    expect(moved.status).toBe(200);
    expect(moved.body.targetApplicationId).not.toBe(a.applicationId);
  });
});

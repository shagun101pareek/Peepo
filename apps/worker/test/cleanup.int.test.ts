import { randomUUID } from 'node:crypto';
import { QueueEvents } from 'bullmq';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEV_GOOGLE_CLIENT_ID,
  DEV_GOOGLE_CLIENT_SECRET,
  DEV_TOKEN_ENC_KEY_V1,
  createGoogleClient,
  createTokenKeyring,
} from '@peepo/core';
import { createPrismaClient } from '@peepo/db';
import { captureLogger, integrationEnv, waitFor } from '@peepo/testkit';
import { runCleanup } from '../src/jobs/cleanup.ts';
import { QUEUES } from '../src/queues.ts';
import { createWorkerRuntime, type WorkerRuntime } from '../src/runtime.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const db = createPrismaClient({ databaseUrl, maxConnections: 4 });
const HOUR = 3_600_000;

function runtimeDeps(prefix: string) {
  return {
    db,
    logger: captureLogger('worker-test').logger,
    redisUrl,
    prefix,
    google: createGoogleClient({
      clientId: DEV_GOOGLE_CLIENT_ID,
      clientSecret: DEV_GOOGLE_CLIENT_SECRET,
    }),
    tokenKeys: createTokenKeyring({ currentVersion: 1, v1: DEV_TOKEN_ENC_KEY_V1 }),
    backfillMode: 'full' as const,
  };
}

async function seed() {
  const user = await db.user.create({
    data: { email: `u-${randomUUID()}@test.invalid`, googleSubject: randomUUID() },
  });
  const session = (expiresAt: Date) =>
    db.session.create({ data: { userId: user.id, tokenHash: randomUUID(), expiresAt } });
  const expired = await session(new Date(Date.now() - HOUR));
  const live = await session(new Date(Date.now() + HOUR));
  return { expired, live };
}

const sessionIds = async () =>
  (await db.session.findMany({ select: { id: true } })).map((s) => s.id);

beforeEach(async () => {
  await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
});
afterAll(() => db.$disconnect());

describe('runCleanup (database)', () => {
  it('deletes only expired sessions, and is idempotent', async () => {
    const { live } = await seed();
    expect(await runCleanup(db)).toEqual({ expiredSessionsDeleted: 1, ignoredEmailsDeleted: 0 });
    expect(await sessionIds()).toEqual([live.id]);
    expect(await runCleanup(db)).toEqual({ expiredSessionsDeleted: 0, ignoredEmailsDeleted: 0 });
    expect(await sessionIds()).toEqual([live.id]);
  });

  it('treats a session expiring exactly now as expired', async () => {
    const { live } = await seed();
    expect(await runCleanup(db, live.expiresAt)).toEqual({
      expiredSessionsDeleted: 2,
      ignoredEmailsDeleted: 0,
    });
  });

  it('deletes IGNORED emails older than 30 days and keeps recent or recruitment rows', async () => {
    const user = await db.user.create({
      data: { email: `u-${randomUUID()}@test.invalid`, googleSubject: randomUUID() },
    });
    const mailbox = await db.mailboxConnection.create({
      data: {
        userId: user.id,
        provider: 'GMAIL',
        emailAddress: `ada-${randomUUID().slice(0, 8)}@gmail.com`,
        status: 'ACTIVE',
        scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      },
    });
    const now = new Date('2026-06-01T00:00:00.000Z');
    const old = new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000);
    const recent = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    const email = (providerMessageId: string, status: 'IGNORED' | 'EXTRACTED', processedAt: Date) =>
      db.emailMessage.create({
        data: {
          userId: user.id,
          mailboxId: mailbox.id,
          providerMessageId,
          providerThreadId: `t-${providerMessageId}`,
          status,
          processedAt,
        },
      });
    const staleIgnored = await email('old-ignored', 'IGNORED', old);
    const freshIgnored = await email('new-ignored', 'IGNORED', recent);
    const extracted = await email('kept-extracted', 'EXTRACTED', old);

    expect(await runCleanup(db, now)).toEqual({
      expiredSessionsDeleted: 0,
      ignoredEmailsDeleted: 1,
    });
    const remaining = (
      await db.emailMessage.findMany({
        where: { mailboxId: mailbox.id },
        select: { id: true },
      })
    ).map((row) => row.id);
    expect(remaining.sort()).toEqual([freshIgnored.id, extracted.id].sort());
    expect(remaining).not.toContain(staleIgnored.id);
    expect(await runCleanup(db, now)).toEqual({
      expiredSessionsDeleted: 0,
      ignoredEmailsDeleted: 0,
    });
  });
});

describe('cleanup job through BullMQ and Redis', () => {
  let runtime: WorkerRuntime;
  let events: QueueEvents;
  let prefix: string;
  const extra: WorkerRuntime[] = [];

  beforeEach(async () => {
    prefix = `test-${randomUUID()}`; // isolates this test's queues in Redis
    runtime = createWorkerRuntime(runtimeDeps(prefix));
    events = new QueueEvents(QUEUES.cleanup.name, { connection: { url: redisUrl }, prefix });
    await events.waitUntilReady();
    await runtime.start();
  });

  afterEach(async () => {
    await runtime.queues.cleanup.obliterate({ force: true });
    for (const r of [runtime, ...extra.splice(0)]) await r.close();
    await events.close();
  });

  it('processes a cleanup job end to end; running it twice gives the same result', async () => {
    const { live } = await seed();
    const first = await runtime.queues.cleanup.add(QUEUES.cleanup.name, {});
    expect(await first.waitUntilFinished(events, 10_000)).toEqual({
      expiredSessionsDeleted: 1,
      ignoredEmailsDeleted: 0,
    });
    const second = await runtime.queues.cleanup.add(QUEUES.cleanup.name, {});
    expect(await second.waitUntilFinished(events, 10_000)).toEqual({
      expiredSessionsDeleted: 0,
      ignoredEmailsDeleted: 0,
    });
    expect(await sessionIds()).toEqual([live.id]);
  });

  it('registers the daily schedule once, however many times the worker starts', async () => {
    const again = createWorkerRuntime({
      ...runtimeDeps(prefix),
      logger: captureLogger().logger,
    });
    extra.push(again);
    await again.start();
    const schedulers = await runtime.queues.cleanup.getJobSchedulers();
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({ key: 'cleanup-daily', pattern: '0 3 * * *', tz: 'UTC' });
  });

  it('fails a malformed job permanently, without retries', async () => {
    const job = await runtime.queues.cleanup.add(QUEUES.cleanup.name, { unexpected: true });
    await expect(job.waitUntilFinished(events, 10_000)).rejects.toThrow(/invalid payload/);
    const stored = await runtime.queues.cleanup.getJob(job.id!);
    expect(await stored?.getState()).toBe('failed');
    expect(stored?.attemptsMade).toBe(1); // attempts: 3 is configured; UnrecoverableError skips retries
  });

  it('lets the active job finish before close() resolves', async () => {
    const { live } = await seed();
    // Hold row locks on the sessions in another transaction, so the job's DELETE blocks mid-flight.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked = false;
    const lockTx = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT 1 FROM "Session" FOR UPDATE`;
        locked = true;
        await held;
      },
      { timeout: 20_000 },
    );
    await waitFor(() => locked);

    const job = await runtime.queues.cleanup.add(QUEUES.cleanup.name, {});
    await waitFor(async () => (await job.getState()) === 'active');

    let closed = false;
    const closing = runtime.close().then(() => (closed = true));
    await new Promise((r) => setTimeout(r, 300));
    expect(closed).toBe(false); // still waiting for the in-flight job

    release();
    await lockTx;
    await closing;
    expect(await sessionIds()).toEqual([live.id]); // the job completed its work
    // Reopen so afterEach can clean up this test's queue.
    runtime = createWorkerRuntime({
      ...runtimeDeps(prefix),
      logger: captureLogger().logger,
    });
  });
});

import { randomUUID } from 'node:crypto';
import { QueueEvents } from 'bullmq';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEV_TOKEN_ENC_KEY_V1,
  GoogleApiError,
  QUEUES,
  asBytes,
  backfillJobId,
  createTokenKeyring,
  emailProcessJobId,
  encryptToken,
  type GoogleClient,
  type GmailListResult,
  type GmailMessageMetadata,
  type GmailProfile,
  type OAuthTokenSet,
} from '@peepo/core';
import { createPrismaClient } from '@peepo/db';
import { captureLogger, integrationEnv, waitFor } from '@peepo/testkit';
import { createWorkerRuntime, type WorkerRuntime } from '../src/runtime.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const db = createPrismaClient({ databaseUrl, maxConnections: 4 });
const tokenKeys = createTokenKeyring({ currentVersion: 1, v1: DEV_TOKEN_ENC_KEY_V1 });
const NOW = new Date('2026-06-01T12:00:00.000Z');

class FakeGmail implements GoogleClient {
  listPages = new Map<string, GmailListResult[]>();
  metadata = new Map<string, GmailMessageMetadata | GoogleApiError>();
  listCalls: { q: string; pageToken?: string | null }[] = [];
  failRefresh = false;

  authorizationUrl(): string {
    throw new Error('unused');
  }
  exchangeCode(): Promise<OAuthTokenSet> {
    return Promise.reject(new Error('unused'));
  }
  verifyIdToken(): Promise<never> {
    return Promise.reject(new Error('unused'));
  }
  async refresh(): Promise<OAuthTokenSet> {
    if (this.failRefresh) throw new GoogleApiError('invalid_grant', 400);
    return {
      accessToken: 'ya29.fresh',
      refreshToken: '1//refresh',
      expiresAt: new Date(NOW.getTime() + 3_600_000),
      idToken: null,
      scopes: [],
    };
  }
  gmailProfile(): Promise<GmailProfile> {
    return Promise.resolve({ emailAddress: 'ada@gmail.com', historyId: '200' });
  }
  async listMessages(
    _accessToken: string,
    input: { q: string; pageToken?: string | null },
  ): Promise<GmailListResult> {
    this.listCalls.push({ q: input.q, pageToken: input.pageToken });
    const key = input.q.includes('from:(') ? 'A' : 'B';
    const pages = this.listPages.get(key) ?? [{ messages: [], nextPageToken: null }];
    if (!input.pageToken) return pages[0] ?? { messages: [], nextPageToken: null };
    const prior = pages.findIndex((p) => p.nextPageToken === input.pageToken);
    return pages[prior + 1] ?? { messages: [], nextPageToken: null };
  }
  async getMessageMetadata(_accessToken: string, messageId: string): Promise<GmailMessageMetadata> {
    const result = this.metadata.get(messageId);
    if (result === undefined) throw new GoogleApiError('not_found', 404);
    if (result instanceof GoogleApiError) throw result;
    return result;
  }
  getMessageContent(): Promise<never> {
    return Promise.reject(new Error('unused'));
  }
  async revoke(): Promise<void> {
    return;
  }
  listHistory(): Promise<{ history: []; nextPageToken: null; historyId: string }> {
    return Promise.resolve({ history: [], nextPageToken: null, historyId: '200' });
  }
  watchMailbox(): Promise<{ historyId: string; expiration: Date }> {
    return Promise.resolve({ historyId: '200', expiration: new Date(NOW.getTime() + 86_400_000) });
  }
  stopMailbox(): Promise<void> {
    return Promise.resolve();
  }
}

async function seedMailbox(options?: { pass?: 'A' | 'B'; pageToken?: string }) {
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
      syncCursor: '100',
      backfillDays: 60,
      backfillFrom: new Date(NOW.getTime() - 60 * 24 * 60 * 60 * 1000),
      backfillPass: options?.pass ?? 'A',
      backfillPageToken: options?.pageToken ?? null,
      syncState: 'SYNCING',
    },
  });
  const access = encryptToken('ya29.access', mailbox.id, tokenKeys);
  const refresh = encryptToken('1//refresh', mailbox.id, tokenKeys);
  await db.mailboxConnection.update({
    where: { id: mailbox.id },
    data: {
      accessTokenEnc: asBytes(access.ciphertext),
      refreshTokenEnc: asBytes(refresh.ciphertext),
      accessTokenExpiresAt: new Date(NOW.getTime() + 3_600_000),
      tokenKeyVersion: access.keyVersion,
    },
  });
  return { user, mailbox };
}

function meta(id: string, from: string, subject: string): GmailMessageMetadata {
  return {
    id,
    threadId: `t-${id}`,
    labelIds: ['INBOX'],
    snippet: 'snippet',
    internalDate: NOW,
    headers: {
      from,
      to: 'ada@gmail.com',
      subject,
      date: NOW.toUTCString(),
      listUnsubscribe: null,
      autoSubmitted: null,
    },
  };
}

describe('mailbox backfill + email-process', () => {
  let runtime: WorkerRuntime;
  let google: FakeGmail;
  let prefix: string;
  let backfillEvents: QueueEvents;
  let emailEvents: QueueEvents;

  beforeEach(async () => {
    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    prefix = `bf-${randomUUID()}`;
    google = new FakeGmail();
    runtime = createWorkerRuntime({
      db,
      logger: captureLogger('backfill-test').logger,
      redisUrl,
      prefix,
      google,
      tokenKeys,
      backfillMode: 'full',
      now: () => NOW,
    });
    backfillEvents = new QueueEvents(QUEUES.mailboxBackfill.name, {
      connection: { url: redisUrl },
      prefix,
    });
    emailEvents = new QueueEvents(QUEUES.emailProcess.name, {
      connection: { url: redisUrl },
      prefix,
    });
    await backfillEvents.waitUntilReady();
    await emailEvents.waitUntilReady();
    await runtime.start();
  });

  afterEach(async () => {
    await runtime.queues.mailboxBackfill.obliterate({ force: true });
    await runtime.queues.emailProcess.obliterate({ force: true });
    await runtime.queues.mailboxSync.obliterate({ force: true });
    await runtime.queues.watchRenew.obliterate({ force: true });
    await runtime.queues.syncSweep.obliterate({ force: true });
    await runtime.queues.cleanup.obliterate({ force: true });
    await runtime.close();
    await backfillEvents.close();
    await emailEvents.close();
  });

  afterAll(() => db.$disconnect());

  it('runs pass A then B, inserts once, and fills metadata', async () => {
    const { mailbox } = await seedMailbox();
    google.listPages.set('A', [
      {
        messages: [
          { id: 'm-a', threadId: 't-a' },
          { id: 'm-both', threadId: 't-both' },
        ],
        nextPageToken: null,
      },
    ]);
    google.listPages.set('B', [
      {
        messages: [
          { id: 'm-both', threadId: 't-both' },
          { id: 'm-b', threadId: 't-b' },
        ],
        nextPageToken: null,
      },
    ]);
    google.metadata.set('m-a', meta('m-a', 'jobs@greenhouse.io', 'Application received'));
    google.metadata.set('m-both', meta('m-both', 'hr@example.com', 'Next steps'));
    google.metadata.set('m-b', meta('m-b', 'noreply@company.com', 'Thanks'));

    const job = await runtime.queues.mailboxBackfill.add(
      QUEUES.mailboxBackfill.name,
      { mailboxId: mailbox.id, pass: 'A' },
      { jobId: backfillJobId(mailbox.id, 'A') },
    );
    await job.waitUntilFinished(backfillEvents, 15_000);

    await waitFor(async () => {
      const row = await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } });
      return row.backfillCompletedAt !== null;
    }, 15_000);

    const emails = await db.emailMessage.findMany({
      where: { mailboxId: mailbox.id },
      orderBy: { providerMessageId: 'asc' },
    });
    expect(emails.map((e) => e.providerMessageId)).toEqual(['m-a', 'm-b', 'm-both']);

    await waitFor(async () => {
      const pending = await db.emailMessage.count({
        where: { mailboxId: mailbox.id, subject: null, status: 'PENDING' },
      });
      return pending === 0;
    }, 15_000);

    const filled = await db.emailMessage.findMany({ where: { mailboxId: mailbox.id } });
    expect(filled.every((e) => e.subject !== null)).toBe(true);
    expect(filled.every((e) => e.status === 'PENDING')).toBe(true);
  }, 30_000);

  it('resumes from a stored page token without duplicating', async () => {
    const { mailbox } = await seedMailbox({ pass: 'A', pageToken: 'p1' });
    google.listPages.set('A', [
      {
        messages: [{ id: 'm1', threadId: 't1' }],
        nextPageToken: 'p1',
      },
      {
        messages: [{ id: 'm2', threadId: 't2' }],
        nextPageToken: null,
      },
    ]);
    google.listPages.set('B', [{ messages: [], nextPageToken: null }]);
    google.metadata.set('m1', meta('m1', 'a@b.com', 'One'));
    google.metadata.set('m2', meta('m2', 'a@b.com', 'Two'));

    // Pre-insert first page as if crash happened after page 1.
    await db.emailMessage.create({
      data: {
        userId: mailbox.userId,
        mailboxId: mailbox.id,
        providerMessageId: 'm1',
        providerThreadId: 't1',
        status: 'PENDING',
        subject: 'One',
        fromAddress: 'a@b.com',
      },
    });

    const job = await runtime.queues.mailboxBackfill.add(
      QUEUES.mailboxBackfill.name,
      { mailboxId: mailbox.id, pass: 'A' },
      { jobId: backfillJobId(mailbox.id, 'A') },
    );
    await job.waitUntilFinished(backfillEvents, 15_000);
    await waitFor(async () => {
      const row = await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } });
      return row.backfillCompletedAt !== null;
    }, 15_000);

    const ids = (
      await db.emailMessage.findMany({
        where: { mailboxId: mailbox.id },
        select: { providerMessageId: true },
      })
    ).map((e) => e.providerMessageId);
    expect(ids.sort()).toEqual(['m1', 'm2']);
    expect(google.listCalls.every((c) => c.pageToken === 'p1' || c.q.includes('-in:chats'))).toBe(
      true,
    );
  }, 30_000);

  it('marks deleted messages IGNORED and stops on invalid_grant', async () => {
    const { mailbox } = await seedMailbox();
    const row = await db.emailMessage.create({
      data: {
        userId: mailbox.userId,
        mailboxId: mailbox.id,
        providerMessageId: 'gone',
        providerThreadId: 't-gone',
        status: 'PENDING',
      },
    });
    google.metadata.set('gone', new GoogleApiError('not_found', 404));

    const job = await runtime.queues.emailProcess.add(
      QUEUES.emailProcess.name,
      { emailMessageId: row.id },
      { jobId: emailProcessJobId(row.id) },
    );
    await job.waitUntilFinished(emailEvents, 10_000);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: row.id } })).status).toBe(
      'IGNORED',
    );

    google.failRefresh = true;
    await db.mailboxConnection.update({
      where: { id: mailbox.id },
      data: { accessTokenExpiresAt: new Date(NOW.getTime() - 1_000) },
    });
    const row2 = await db.emailMessage.create({
      data: {
        userId: mailbox.userId,
        mailboxId: mailbox.id,
        providerMessageId: 'later',
        providerThreadId: 't-later',
        status: 'PENDING',
      },
    });
    const failJob = await runtime.queues.emailProcess.add(
      QUEUES.emailProcess.name,
      { emailMessageId: row2.id },
      { jobId: emailProcessJobId(row2.id) },
    );
    await expect(failJob.waitUntilFinished(emailEvents, 10_000)).rejects.toThrow(/reauth|invalid/);
    expect(
      (await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } })).status,
    ).toBe('REAUTH_REQUIRED');
  }, 30_000);

  it('skips pass B when BACKFILL_MODE is priority', async () => {
    await runtime.close();
    await backfillEvents.close();
    await emailEvents.close();
    runtime = createWorkerRuntime({
      db,
      logger: captureLogger('backfill-priority').logger,
      redisUrl,
      prefix,
      google,
      tokenKeys,
      backfillMode: 'priority',
      now: () => NOW,
    });
    backfillEvents = new QueueEvents(QUEUES.mailboxBackfill.name, {
      connection: { url: redisUrl },
      prefix,
    });
    emailEvents = new QueueEvents(QUEUES.emailProcess.name, {
      connection: { url: redisUrl },
      prefix,
    });
    await backfillEvents.waitUntilReady();
    await emailEvents.waitUntilReady();
    await runtime.start();

    const { mailbox } = await seedMailbox();
    google.listPages.set('A', [
      { messages: [{ id: 'only-a', threadId: 't' }], nextPageToken: null },
    ]);
    google.listPages.set('B', [
      { messages: [{ id: 'should-not', threadId: 't2' }], nextPageToken: null },
    ]);
    google.metadata.set('only-a', meta('only-a', 'jobs@greenhouse.io', 'Hi'));

    const job = await runtime.queues.mailboxBackfill.add(
      QUEUES.mailboxBackfill.name,
      { mailboxId: mailbox.id, pass: 'A' },
      { jobId: backfillJobId(mailbox.id, 'A') },
    );
    await job.waitUntilFinished(backfillEvents, 15_000);
    await waitFor(async () => {
      const row = await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } });
      return row.backfillCompletedAt !== null;
    }, 10_000);

    const ids = await db.emailMessage.findMany({ where: { mailboxId: mailbox.id } });
    expect(ids.map((e) => e.providerMessageId)).toEqual(['only-a']);
    expect(google.listCalls.some((c) => !c.q.includes('from:('))).toBe(false);
  }, 30_000);

  it('exits without advancing when the mailbox is disconnected', async () => {
    const { mailbox } = await seedMailbox();
    await db.mailboxConnection.update({
      where: { id: mailbox.id },
      data: { status: 'DISCONNECTED', refreshTokenEnc: null, accessTokenEnc: null },
    });
    google.listPages.set('A', [{ messages: [{ id: 'x', threadId: 't' }], nextPageToken: null }]);
    const job = await runtime.queues.mailboxBackfill.add(
      QUEUES.mailboxBackfill.name,
      { mailboxId: mailbox.id, pass: 'A' },
      { jobId: backfillJobId(mailbox.id, 'A') },
    );
    await job.waitUntilFinished(backfillEvents, 10_000);
    expect(await db.emailMessage.count({ where: { mailboxId: mailbox.id } })).toBe(0);
    expect(
      (await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } }))
        .backfillCompletedAt,
    ).toBeNull();
  });

  it('honours the per-mailbox lease so a second concurrent backfill exits', async () => {
    const { mailbox } = await seedMailbox();
    // Hold the lease into the future so the job cannot acquire it.
    await db.mailboxConnection.update({
      where: { id: mailbox.id },
      data: { syncLeaseUntil: new Date(NOW.getTime() + 60_000) },
    });
    google.listPages.set('A', [
      { messages: [{ id: 'leased', threadId: 't' }], nextPageToken: null },
    ]);
    const job = await runtime.queues.mailboxBackfill.add(
      QUEUES.mailboxBackfill.name,
      { mailboxId: mailbox.id, pass: 'A' },
      { jobId: backfillJobId(mailbox.id, 'A') },
    );
    await job.waitUntilFinished(backfillEvents, 10_000);
    expect(await db.emailMessage.count({ where: { mailboxId: mailbox.id } })).toBe(0);
    expect(google.listCalls).toHaveLength(0);
  });

  it('retries a transient Gmail failure then fills metadata', async () => {
    const { mailbox } = await seedMailbox();
    const row = await db.emailMessage.create({
      data: {
        userId: mailbox.userId,
        mailboxId: mailbox.id,
        providerMessageId: 'flaky',
        providerThreadId: 't-flaky',
        status: 'PENDING',
      },
    });
    let calls = 0;
    const original = google.getMessageMetadata.bind(google);
    google.getMessageMetadata = async (token, id) => {
      calls += 1;
      if (calls === 1) throw new GoogleApiError('transient', 503);
      return original(token, id);
    };
    google.metadata.set('flaky', meta('flaky', 'jobs@greenhouse.io', 'Retry me'));

    const job = await runtime.queues.emailProcess.add(
      QUEUES.emailProcess.name,
      { emailMessageId: row.id },
      { jobId: emailProcessJobId(row.id), attempts: 3, backoff: { type: 'fixed', delay: 50 } },
    );
    await job.waitUntilFinished(emailEvents, 15_000);
    const updated = await db.emailMessage.findUniqueOrThrow({ where: { id: row.id } });
    expect(updated.subject).toBe('Retry me');
    expect(updated.status).toBe('PENDING');
    expect(calls).toBeGreaterThanOrEqual(2);
  }, 20_000);
});

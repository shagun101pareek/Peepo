import { randomUUID } from 'node:crypto';
import { QueueEvents } from 'bullmq';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEV_TOKEN_ENC_KEY_V1,
  GoogleApiError,
  QUEUES,
  SYNC_JOB_OPTIONS,
  asBytes,
  createTokenKeyring,
  encryptToken,
  mailboxSyncJobId,
  type GmailHistoryListResult,
  type GmailListResult,
  type GmailMessageMetadata,
  type GmailProfile,
  type GmailWatchResult,
  type GoogleClient,
  type OAuthTokenSet,
} from '@peepo/core';
import { createPrismaClient } from '@peepo/db';
import { captureLogger, integrationEnv, waitFor } from '@peepo/testkit';
import { enqueueStableJob } from '../src/enqueue.ts';
import { createWorkerRuntime, type WorkerRuntime } from '../src/runtime.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const db = createPrismaClient({ databaseUrl, maxConnections: 4 });
const tokenKeys = createTokenKeyring({ currentVersion: 1, v1: DEV_TOKEN_ENC_KEY_V1 });
const NOW = new Date('2026-06-01T12:00:00.000Z');

class FakeGmail implements GoogleClient {
  historyPages: GmailHistoryListResult[] = [{ history: [], nextPageToken: null, historyId: '150' }];
  historyCalls: { startHistoryId: string; pageToken?: string | null }[] = [];
  watchCalls = 0;
  callOrder: string[] = [];
  historyError: GoogleApiError | null = null;
  listPages: GmailListResult[] = [{ messages: [], nextPageToken: null }];
  metadata = new Map<string, GmailMessageMetadata>();
  profileHistoryId = '300';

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
    return {
      accessToken: 'ya29.fresh',
      refreshToken: '1//refresh',
      expiresAt: new Date(NOW.getTime() + 3_600_000),
      idToken: null,
      scopes: [],
    };
  }
  gmailProfile(): Promise<GmailProfile> {
    return Promise.resolve({ emailAddress: 'ada@gmail.com', historyId: this.profileHistoryId });
  }
  async listMessages(
    _accessToken: string,
    input: { q: string; pageToken?: string | null },
  ): Promise<GmailListResult> {
    if (!input.pageToken) return this.listPages[0] ?? { messages: [], nextPageToken: null };
    const prior = this.listPages.findIndex((p) => p.nextPageToken === input.pageToken);
    return this.listPages[prior + 1] ?? { messages: [], nextPageToken: null };
  }
  async getMessageMetadata(_accessToken: string, messageId: string): Promise<GmailMessageMetadata> {
    const result = this.metadata.get(messageId);
    if (result === undefined) throw new GoogleApiError('not_found', 404);
    return result;
  }
  getMessageContent(): Promise<never> {
    return Promise.reject(new Error('unused'));
  }
  async listHistory(
    _accessToken: string,
    input: { startHistoryId: string; pageToken?: string | null },
  ): Promise<GmailHistoryListResult> {
    this.callOrder.push('history');
    this.historyCalls.push({ startHistoryId: input.startHistoryId, pageToken: input.pageToken });
    if (this.historyError) throw this.historyError;
    if (!input.pageToken) return this.historyPages[0] ?? emptyHistory('150');
    const prior = this.historyPages.findIndex((p) => p.nextPageToken === input.pageToken);
    return this.historyPages[prior + 1] ?? emptyHistory('150');
  }
  watchMailbox(): Promise<GmailWatchResult> {
    this.watchCalls += 1;
    this.callOrder.push('watch');
    return Promise.resolve({ historyId: '999', expiration: new Date(NOW.getTime() + 86_400_000) });
  }
  async stopMailbox(): Promise<void> {
    return;
  }
  async revoke(): Promise<void> {
    return;
  }
}

function emptyHistory(historyId: string): GmailHistoryListResult {
  return { history: [], nextPageToken: null, historyId };
}

function meta(id: string): GmailMessageMetadata {
  return {
    id,
    threadId: `t-${id}`,
    labelIds: ['INBOX'],
    snippet: 'snippet',
    internalDate: NOW,
    headers: {
      from: 'jobs@greenhouse.io',
      to: 'ada@gmail.com',
      subject: 'Application received',
      date: NOW.toUTCString(),
      listUnsubscribe: null,
      autoSubmitted: null,
    },
  };
}

async function seedMailbox(overrides?: {
  backfillCompletedAt?: Date | null;
  backfillPass?: string | null;
  syncCursor?: string;
  syncLeaseUntil?: Date | null;
}) {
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
      syncCursor: overrides?.syncCursor ?? '100',
      backfillDays: 60,
      backfillFrom: new Date(NOW.getTime() - 60 * 24 * 60 * 60 * 1000),
      backfillCompletedAt:
        overrides?.backfillCompletedAt === undefined ? NOW : overrides.backfillCompletedAt,
      backfillPass: overrides?.backfillPass === undefined ? null : overrides.backfillPass,
      syncState: 'IDLE',
      syncLeaseUntil: overrides?.syncLeaseUntil ?? null,
      lastSyncedAt: NOW,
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
  return mailbox;
}

describe('mailbox history sync', () => {
  let runtime: WorkerRuntime;
  let google: FakeGmail;
  let prefix: string;
  let syncEvents: QueueEvents;
  let emailEvents: QueueEvents;

  beforeEach(async () => {
    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    prefix = `sync-${randomUUID()}`;
    google = new FakeGmail();
    runtime = createWorkerRuntime({
      db,
      logger: captureLogger('sync-test').logger,
      redisUrl,
      prefix,
      google,
      tokenKeys,
      backfillMode: 'full',
      pubsubTopic: 'projects/peepo-test/topics/gmail',
      now: () => NOW,
    });
    syncEvents = new QueueEvents(QUEUES.mailboxSync.name, {
      connection: { url: redisUrl },
      prefix,
    });
    emailEvents = new QueueEvents(QUEUES.emailProcess.name, {
      connection: { url: redisUrl },
      prefix,
    });
    await syncEvents.waitUntilReady();
    await emailEvents.waitUntilReady();
    await runtime.start();
  });

  afterEach(async () => {
    await runtime.queues.mailboxSync.obliterate({ force: true });
    await runtime.queues.emailProcess.obliterate({ force: true });
    await runtime.queues.mailboxBackfill.obliterate({ force: true });
    await runtime.queues.watchRenew.obliterate({ force: true });
    await runtime.queues.syncSweep.obliterate({ force: true });
    await runtime.queues.cleanup.obliterate({ force: true });
    await runtime.close();
    await syncEvents.close();
    await emailEvents.close();
  });

  afterAll(() => db.$disconnect());

  async function runSync(mailboxId: string) {
    await enqueueStableJob(
      runtime.queues.mailboxSync,
      QUEUES.mailboxSync.name,
      { mailboxId },
      { jobId: mailboxSyncJobId(mailboxId), ...SYNC_JOB_OPTIONS },
    );
    const job = await runtime.queues.mailboxSync.getJob(mailboxSyncJobId(mailboxId));
    await job?.waitUntilFinished(syncEvents, 10_000);
  }

  it('ingests typed history, fills metadata, and advances the cursor after the last page', async () => {
    const mailbox = await seedMailbox();
    google.historyPages = [
      {
        history: [
          {
            id: '110',
            messagesAdded: [
              { message: { id: 'm-new', threadId: 't-new', labelIds: ['INBOX'] } },
              { message: { id: 'm-draft', threadId: 't-draft', labelIds: ['DRAFT'] } },
            ],
            messagesDeleted: [],
            labelsAdded: [],
            labelsRemoved: [],
          },
        ],
        nextPageToken: 'p2',
        historyId: '120',
      },
      {
        history: [
          {
            id: '130',
            messagesAdded: [],
            messagesDeleted: [],
            labelsAdded: [],
            labelsRemoved: [
              {
                message: { id: 'm-restored', threadId: 't-restored', labelIds: ['INBOX'] },
                labelIds: ['TRASH'],
              },
            ],
          },
        ],
        nextPageToken: null,
        historyId: '180',
      },
    ];
    google.metadata.set('m-new', meta('m-new'));
    google.metadata.set('m-restored', meta('m-restored'));

    await runSync(mailbox.id);
    await waitFor(async () => {
      const rows = await db.emailMessage.findMany({ where: { mailboxId: mailbox.id } });
      return (
        rows.filter(
          (r) => r.status === 'IGNORED' || r.status === 'PROCESSED' || r.status === 'NEEDS_REVIEW',
        ).length === 2
      );
    }, 10_000);

    const ids = (
      await db.emailMessage.findMany({
        where: { mailboxId: mailbox.id },
        orderBy: { providerMessageId: 'asc' },
      })
    ).map((r) => r.providerMessageId);
    expect(ids).toEqual(['m-new', 'm-restored']);
    const after = await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } });
    expect(after.syncCursor).toBe('180');
    expect(google.historyCalls.map((c) => c.startHistoryId)).toEqual(['100', '100']);
    expect(google.callOrder[0]).toBe('watch');
    expect(after.subscriptionExpiresAt?.toISOString()).toBe(
      new Date(NOW.getTime() + 86_400_000).toISOString(),
    );
  }, 20_000);

  it('registers watch before catch-up and never copies watch historyId onto syncCursor', async () => {
    const mailbox = await seedMailbox({ syncCursor: '100' });
    google.historyPages = [{ history: [], nextPageToken: null, historyId: '140' }];
    await runSync(mailbox.id);
    const after = await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } });
    expect(google.watchCalls).toBe(1);
    expect(google.callOrder).toEqual(['watch', 'history']);
    expect(google.historyCalls[0]?.startHistoryId).toBe('100');
    expect(after.syncCursor).toBe('140');
    expect(after.syncCursor).not.toBe('999');
  }, 20_000);

  it('skips sync while listing is not drained and coexists with pending metadata rows', async () => {
    const listing = await seedMailbox({ backfillCompletedAt: null, backfillPass: 'A' });
    google.historyPages = [
      {
        history: [
          {
            id: '110',
            messagesAdded: [{ message: { id: 'late', threadId: 't', labelIds: ['INBOX'] } }],
            messagesDeleted: [],
            labelsAdded: [],
            labelsRemoved: [],
          },
        ],
        nextPageToken: null,
        historyId: '180',
      },
    ];
    await enqueueStableJob(
      runtime.queues.mailboxSync,
      QUEUES.mailboxSync.name,
      { mailboxId: listing.id },
      { jobId: mailboxSyncJobId(listing.id), ...SYNC_JOB_OPTIONS },
    );
    await waitFor(async () => {
      const job = await runtime.queues.mailboxSync.getJob(mailboxSyncJobId(listing.id));
      return job === undefined || (await job.getState()) === 'completed';
    }, 10_000);
    expect(google.historyCalls).toHaveLength(0);
    expect(await db.emailMessage.count({ where: { mailboxId: listing.id } })).toBe(0);

    const drained = await seedMailbox();
    await db.emailMessage.create({
      data: {
        userId: drained.userId,
        mailboxId: drained.id,
        providerMessageId: 'pending-meta',
        providerThreadId: 't-pending',
        status: 'PENDING',
      },
    });
    google.metadata.set('pending-meta', meta('pending-meta'));
    google.metadata.set('live-1', meta('live-1'));
    google.historyPages = [
      {
        history: [
          {
            id: '110',
            messagesAdded: [{ message: { id: 'live-1', threadId: 't-live', labelIds: ['INBOX'] } }],
            messagesDeleted: [],
            labelsAdded: [],
            labelsRemoved: [],
          },
        ],
        nextPageToken: null,
        historyId: '190',
      },
    ];
    await runSync(drained.id);
    await waitFor(async () => {
      const live = await db.emailMessage.findFirst({
        where: { mailboxId: drained.id, providerMessageId: 'live-1' },
      });
      return (
        live?.status === 'IGNORED' ||
        live?.status === 'PROCESSED' ||
        live?.status === 'NEEDS_REVIEW'
      );
    }, 10_000);
    expect(
      (await db.mailboxConnection.findUniqueOrThrow({ where: { id: drained.id } })).syncCursor,
    ).toBe('190');
  }, 20_000);

  it('honours the listing lease and recovers an expired history cursor', async () => {
    const leased = await seedMailbox({ syncLeaseUntil: new Date(NOW.getTime() + 60_000) });
    await enqueueStableJob(
      runtime.queues.mailboxSync,
      QUEUES.mailboxSync.name,
      { mailboxId: leased.id },
      { jobId: mailboxSyncJobId(leased.id), ...SYNC_JOB_OPTIONS },
    );
    await waitFor(async () => {
      const job = await runtime.queues.mailboxSync.getJob(mailboxSyncJobId(leased.id));
      return job === undefined || (await job.getState()) === 'completed';
    }, 10_000);
    expect(google.historyCalls).toHaveLength(0);

    const expired = await seedMailbox();
    google.historyError = new GoogleApiError('not_found', 404);
    google.listPages = [{ messages: [{ id: 'recovered', threadId: 't-r' }], nextPageToken: null }];
    google.metadata.set('recovered', meta('recovered'));
    google.profileHistoryId = '400';
    await enqueueStableJob(
      runtime.queues.mailboxSync,
      QUEUES.mailboxSync.name,
      { mailboxId: expired.id },
      { jobId: mailboxSyncJobId(expired.id), ...SYNC_JOB_OPTIONS },
    );
    await waitFor(async () => {
      const row = await db.mailboxConnection.findUniqueOrThrow({ where: { id: expired.id } });
      return row.syncCursor === '400' && row.syncState === 'IDLE';
    }, 10_000);
    expect(
      await db.emailMessage.count({
        where: { mailboxId: expired.id, providerMessageId: 'recovered' },
      }),
    ).toBe(1);
  }, 20_000);

  it('marks a metadata-less pending row ignored when history reports messagesDeleted', async () => {
    const mailbox = await seedMailbox();
    await db.emailMessage.create({
      data: {
        userId: mailbox.userId,
        mailboxId: mailbox.id,
        providerMessageId: 'gone',
        providerThreadId: 't-gone',
        status: 'PENDING',
      },
    });
    google.historyPages = [
      {
        history: [
          {
            id: '110',
            messagesAdded: [],
            messagesDeleted: [{ message: { id: 'gone', threadId: 't-gone', labelIds: [] } }],
            labelsAdded: [],
            labelsRemoved: [],
          },
        ],
        nextPageToken: null,
        historyId: '160',
      },
    ];
    await runSync(mailbox.id);
    const row = await db.emailMessage.findFirstOrThrow({
      where: { mailboxId: mailbox.id, providerMessageId: 'gone' },
    });
    expect(row.status).toBe('IGNORED');
    expect(row.lastErrorCode).toBe('message_not_found');
  }, 20_000);

  it('renews an expiring watch without changing syncCursor and sweep enqueues stale mailboxes', async () => {
    const mailbox = await seedMailbox();
    await db.mailboxConnection.update({
      where: { id: mailbox.id },
      data: {
        subscriptionExpiresAt: new Date(NOW.getTime() + 60_000),
        lastSyncedAt: new Date(NOW.getTime() - 20 * 60_000),
      },
    });
    const { renewExpiringWatches } = await import('../src/jobs/watch.ts');
    const { sweepMailboxes } = await import('../src/jobs/sweep.ts');
    await renewExpiringWatches({
      db,
      google,
      tokenKeys,
      logger: captureLogger('watch-test').logger,
      now: () => NOW,
      pubsubTopic: 'projects/peepo-test/topics/gmail',
    });
    const renewed = await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } });
    expect(renewed.syncCursor).toBe('100');
    expect(renewed.subscriptionExpiresAt?.getTime()).toBe(NOW.getTime() + 86_400_000);

    const enqueued = await sweepMailboxes({
      db,
      logger: captureLogger('sweep-test').logger,
      now: () => NOW,
      mailboxSync: runtime.queues.mailboxSync,
    });
    expect(enqueued).toBeGreaterThanOrEqual(1);
  }, 20_000);
});

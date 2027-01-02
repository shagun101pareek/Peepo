import { randomUUID } from 'node:crypto';
import { QueueEvents } from 'bullmq';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AiClientError,
  DEV_TOKEN_ENC_KEY_V1,
  GoogleApiError,
  QUEUES,
  asBytes,
  createFakeAiClient,
  createTokenKeyring,
  emailProcessJobId,
  encryptToken,
  type AiClient,
  type GmailMessageContent,
  type GmailMessageMetadata,
  type GoogleClient,
  type OAuthTokenSet,
} from '@peepo/core';
import { createPrismaClient } from '@peepo/db';
import { captureLogger, integrationEnv, waitFor } from '@peepo/testkit';
import { enqueuePendingEmailJobs } from '../src/jobs/catch-up.ts';
import { createWorkerRuntime, type WorkerRuntime } from '../src/runtime.ts';

const { databaseUrl, redisUrl } = integrationEnv();
const db = createPrismaClient({ databaseUrl, maxConnections: 4 });
const tokenKeys = createTokenKeyring({ currentVersion: 1, v1: DEV_TOKEN_ENC_KEY_V1 });
const NOW = new Date('2026-06-01T12:00:00.000Z');
const BODY_SECRET = 'BODY_SECRET_TOKEN_MUST_NOT_PERSIST';

const TRIAGE_RECRUITMENT = {
  isRecruitment: true,
  category: 'INTERVIEW_INVITATION',
  language: 'en',
  confidence: 0.94,
};

const TRIAGE_IGNORE = {
  isRecruitment: false,
  category: 'NOT_RELEVANT',
  language: 'en',
  confidence: 0.95,
};

const TRIAGE_UNCERTAIN = {
  isRecruitment: false,
  category: 'NOT_RELEVANT',
  language: 'en',
  confidence: 0.4,
};

const EXTRACT_OK = {
  category: 'INTERVIEW_INVITATION',
  categoryConfidence: 0.93,
  isActualApplicationEmail: true,
  company: 'Acme',
  jobTitle: 'Software Engineer',
  jobReqId: 'REQ-1042',
  location: null,
  employmentType: null,
  applicationDate: '2026-05-20',
  applicationSource: null,
  applicationUrl: 'https://jobs.acme.example/apply/1042',
  salaryText: null,
  recruiter: { name: 'Jane Doe', email: 'jane.doe@acme.example' },
  assessment: null,
  interview: { startsAt: '2026-06-15T14:00:00.000Z', format: 'VIDEO', round: null },
  nextSteps: null,
  instructions: null,
};

class FakeGmail implements GoogleClient {
  metadata = new Map<string, GmailMessageMetadata | GoogleApiError>();
  content = new Map<string, GmailMessageContent | GoogleApiError>();
  contentCalls: string[] = [];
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
  gmailProfile(): Promise<{ emailAddress: string; historyId: string }> {
    return Promise.resolve({ emailAddress: 'ada@gmail.com', historyId: '200' });
  }
  listMessages(): Promise<{ messages: []; nextPageToken: null }> {
    return Promise.resolve({ messages: [], nextPageToken: null });
  }
  async getMessageMetadata(_accessToken: string, messageId: string): Promise<GmailMessageMetadata> {
    const result = this.metadata.get(messageId);
    if (result === undefined) throw new GoogleApiError('not_found', 404);
    if (result instanceof GoogleApiError) throw result;
    return result;
  }
  async getMessageContent(_accessToken: string, messageId: string): Promise<GmailMessageContent> {
    this.contentCalls.push(messageId);
    const result = this.content.get(messageId);
    if (result === undefined) throw new GoogleApiError('not_found', 404);
    if (result instanceof GoogleApiError) throw result;
    return result;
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
  async revoke(): Promise<void> {
    return;
  }
}

function meta(id: string, from = 'Acme Recruiting <jobs@acme.example>'): GmailMessageMetadata {
  return {
    id,
    threadId: `t-${id}`,
    labelIds: ['INBOX'],
    snippet: 'Please join the interview',
    internalDate: NOW,
    headers: {
      from,
      to: 'ada@gmail.com',
      subject: 'Interview invitation from Acme',
      date: NOW.toUTCString(),
      listUnsubscribe: null,
      autoSubmitted: null,
    },
  };
}

function content(id: string): GmailMessageContent {
  return {
    id,
    threadId: `t-${id}`,
    labelIds: ['INBOX'],
    text: `Acme Software Engineer interview for REQ-1042. https://jobs.acme.example/apply/1042 jane.doe@acme.example ${BODY_SECRET}`,
    truncated: false,
    calendar: null,
  };
}

async function seedMailbox(status: 'ACTIVE' | 'DISCONNECTED' = 'ACTIVE') {
  const user = await db.user.create({
    data: {
      email: `u-${randomUUID()}@test.invalid`,
      googleSubject: randomUUID(),
      timezone: 'UTC',
    },
  });
  const mailbox = await db.mailboxConnection.create({
    data: {
      userId: user.id,
      provider: 'GMAIL',
      emailAddress: `ada-${randomUUID().slice(0, 8)}@gmail.com`,
      status,
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    },
  });
  if (status === 'ACTIVE') {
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
  }
  return { user, mailbox };
}

async function seedEmail(
  mailbox: { id: string; userId: string },
  providerMessageId: string,
  extra: Record<string, unknown> = {},
) {
  return db.emailMessage.create({
    data: {
      userId: mailbox.userId,
      mailboxId: mailbox.id,
      providerMessageId,
      providerThreadId: `t-${providerMessageId}`,
      status: 'PENDING',
      ...extra,
    },
  });
}

describe('email-process AI pipeline', () => {
  let runtime: WorkerRuntime;
  let google: FakeGmail;
  let ai: AiClient;
  let prefix: string;
  let emailEvents: QueueEvents;
  let logs: () => string;

  async function start(aiClient: AiClient = ai) {
    const captured = captureLogger('email-process-test');
    logs = captured.output;
    runtime = createWorkerRuntime({
      db,
      logger: captured.logger,
      redisUrl,
      prefix,
      google,
      ai: aiClient,
      extractModel: 'fake',
      tokenKeys,
      backfillMode: 'full',
      now: () => NOW,
    });
    emailEvents = new QueueEvents(QUEUES.emailProcess.name, {
      connection: { url: redisUrl },
      prefix,
    });
    await emailEvents.waitUntilReady();
    await runtime.start();
  }

  beforeEach(async () => {
    await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
    prefix = `ep-${randomUUID()}`;
    google = new FakeGmail();
    ai = createFakeAiClient({ triage: TRIAGE_RECRUITMENT, extract: EXTRACT_OK });
  });

  afterEach(async () => {
    await runtime.queues.emailProcess.obliterate({ force: true });
    await runtime.queues.mailboxSync.obliterate({ force: true });
    await runtime.queues.mailboxBackfill.obliterate({ force: true });
    await runtime.queues.watchRenew.obliterate({ force: true });
    await runtime.queues.syncSweep.obliterate({ force: true });
    await runtime.queues.cleanup.obliterate({ force: true });
    await runtime.close();
    await emailEvents.close();
  });

  afterAll(() => db.$disconnect());

  async function runEmail(emailMessageId: string) {
    const job = await runtime.queues.emailProcess.add(
      QUEUES.emailProcess.name,
      { emailMessageId },
      {
        jobId: emailProcessJobId(emailMessageId),
        attempts: 3,
        backoff: { type: 'fixed', delay: 40 },
      },
    );
    return job.waitUntilFinished(emailEvents, 15_000);
  }

  it('triages metadata first and ignores high-confidence NOT_RELEVANT without fetching the body', async () => {
    await start(createFakeAiClient({ triage: TRIAGE_IGNORE, extract: EXTRACT_OK }));
    const { mailbox } = await seedMailbox();
    google.metadata.set('m-ignore', meta('m-ignore'));
    google.content.set('m-ignore', content('m-ignore'));
    const row = await seedEmail(mailbox, 'm-ignore');

    await runEmail(row.id);
    const updated = await db.emailMessage.findUniqueOrThrow({ where: { id: row.id } });
    expect(updated.status).toBe('IGNORED');
    expect(updated.lastErrorCode).toBe('not_relevant');
    expect(updated.subject).toBeNull();
    expect(updated.snippet).toBeNull();
    expect(updated.extraction).toBeNull();
    expect(google.contentCalls).toEqual([]);
    expect(await db.application.count()).toBe(0);
    expect(await db.matchReview.count()).toBe(0);
  });

  it('fetches the body only for recruitment mail and stores extraction without the body', async () => {
    await start();
    const { mailbox } = await seedMailbox();
    google.metadata.set('m-ok', meta('m-ok'));
    google.content.set('m-ok', content('m-ok'));
    const row = await seedEmail(mailbox, 'm-ok');

    await runEmail(row.id);
    const updated = await db.emailMessage.findUniqueOrThrow({ where: { id: row.id } });
    expect(updated.status).toBe('PROCESSED');
    expect(updated.category).toBe('INTERVIEW_INVITATION');
    expect(updated.confidence).toBe(0.93);
    expect(updated.extractorModel).toBe('fake');
    expect(updated.promptVersion).toBe('extract-v1');
    expect(updated.language).toBe('en');
    expect(updated.extraction).toMatchObject({ company: 'Acme', jobReqId: 'REQ-1042' });
    expect(JSON.stringify(updated)).not.toContain(BODY_SECRET);
    expect(google.contentCalls).toEqual(['m-ok']);
    expect(logs()).not.toContain(BODY_SECRET);
    expect(await db.application.count()).toBe(1);
    expect(await db.applicationEvent.count()).toBe(1);
    expect(await db.matchReview.count()).toBe(0);
  });

  it('sends uncertain triage to extraction and marks needs_review results NEEDS_REVIEW', async () => {
    await start(
      createFakeAiClient({
        triage: TRIAGE_UNCERTAIN,
        extract: { ...EXTRACT_OK, company: 'Invented Corp' },
      }),
    );
    const { mailbox } = await seedMailbox();
    google.metadata.set('m-review', meta('m-review'));
    google.content.set('m-review', content('m-review'));
    const row = await seedEmail(mailbox, 'm-review');

    await runEmail(row.id);
    const updated = await db.emailMessage.findUniqueOrThrow({ where: { id: row.id } });
    expect(google.contentCalls).toEqual(['m-review']);
    expect(updated.status).toBe('NEEDS_REVIEW');
    expect(updated.lastErrorCode).toBe('extraction_needs_review');
    expect(updated.extraction).toMatchObject({ company: null });
    expect(await db.application.count()).toBe(0);
    expect(await db.matchReview.count()).toBe(0);
  });

  it('matches an EXTRACTED backlog row without fetching Gmail again', async () => {
    await start();
    const { mailbox } = await seedMailbox();
    const row = await seedEmail(mailbox, 'm-backlog', {
      subject: 'Interview invitation from Acme',
      snippet: 'Please join the interview',
      fromAddress: 'jobs@acme.example',
      receivedAt: NOW,
      status: 'EXTRACTED',
      category: 'INTERVIEW_INVITATION',
      confidence: 0.93,
      extraction: EXTRACT_OK,
    });
    await enqueuePendingEmailJobs(db, runtime.queues.emailProcess, mailbox.id);
    await waitFor(async () => {
      const updated = await db.emailMessage.findUniqueOrThrow({ where: { id: row.id } });
      return updated.status === 'PROCESSED';
    }, 10_000);
    expect(google.contentCalls).toEqual([]);
    expect(await db.application.count()).toBe(1);
  });

  it('leaves PENDING rows untouched when the mailbox is disconnected', async () => {
    await start();
    const { mailbox } = await seedMailbox('DISCONNECTED');
    const row = await seedEmail(mailbox, 'm-disc');
    await runEmail(row.id);
    const updated = await db.emailMessage.findUniqueOrThrow({ where: { id: row.id } });
    expect(updated.status).toBe('PENDING');
    expect(google.contentCalls).toEqual([]);
  });

  it('retries a transient AI failure and then extracts', async () => {
    let calls = 0;
    const flaky = createFakeAiClient({ triage: TRIAGE_RECRUITMENT, extract: EXTRACT_OK });
    const wrapped: AiClient = {
      triage: (input) => flaky.triage(input),
      extract: (input) => flaky.extract(input),
      extractValidated: async (input, triage) => {
        calls += 1;
        if (calls === 1) throw new AiClientError('transient', 503);
        return flaky.extractValidated(input, triage);
      },
    };
    await start(wrapped);
    const { mailbox } = await seedMailbox();
    google.metadata.set('m-retry', meta('m-retry'));
    google.content.set('m-retry', content('m-retry'));
    const row = await seedEmail(mailbox, 'm-retry');

    await runEmail(row.id);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: row.id } })).status).toBe(
      'PROCESSED',
    );
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('marks permanent AI failures FAILED and ignores a missing full message', async () => {
    await start({
      triage: (input) => createFakeAiClient({ triage: TRIAGE_RECRUITMENT }).triage(input),
      extract: () => Promise.reject(new AiClientError('permanent', 400)),
      extractValidated: () => Promise.reject(new AiClientError('permanent', 400)),
    });
    const { mailbox } = await seedMailbox();
    google.metadata.set('m-fail', meta('m-fail'));
    google.content.set('m-fail', content('m-fail'));
    const failRow = await seedEmail(mailbox, 'm-fail');
    await expect(runEmail(failRow.id)).rejects.toThrow(/ai permanent/);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: failRow.id } })).status).toBe(
      'FAILED',
    );

    google.metadata.set('m-gone', meta('m-gone'));
    google.content.set('m-gone', new GoogleApiError('not_found', 404));
    const gone = await seedEmail(mailbox, 'm-gone');
    await runtime.queues.emailProcess.add(
      QUEUES.emailProcess.name,
      { emailMessageId: gone.id },
      { jobId: emailProcessJobId(gone.id) },
    );
    await waitFor(async () => {
      const row = await db.emailMessage.findUniqueOrThrow({ where: { id: gone.id } });
      return row.status === 'IGNORED';
    }, 10_000);
  });

  it('resets to PENDING on invalid_grant and catches up metadata-filled PENDING rows', async () => {
    await start();
    const { mailbox } = await seedMailbox();
    google.failRefresh = true;
    await db.mailboxConnection.update({
      where: { id: mailbox.id },
      data: { accessTokenExpiresAt: new Date(NOW.getTime() - 1_000) },
    });
    const authRow = await seedEmail(mailbox, 'm-auth');
    await expect(runEmail(authRow.id)).rejects.toThrow(/reauth|invalid/);
    expect((await db.emailMessage.findUniqueOrThrow({ where: { id: authRow.id } })).status).toBe(
      'PENDING',
    );
    expect(
      (await db.mailboxConnection.findUniqueOrThrow({ where: { id: mailbox.id } })).status,
    ).toBe('REAUTH_REQUIRED');

    google.failRefresh = false;
    const access = encryptToken('ya29.access', mailbox.id, tokenKeys);
    const refresh = encryptToken('1//refresh', mailbox.id, tokenKeys);
    await db.mailboxConnection.update({
      where: { id: mailbox.id },
      data: {
        status: 'ACTIVE',
        accessTokenEnc: asBytes(access.ciphertext),
        refreshTokenEnc: asBytes(refresh.ciphertext),
        accessTokenExpiresAt: new Date(NOW.getTime() + 3_600_000),
        tokenKeyVersion: access.keyVersion,
        lastErrorCode: null,
      },
    });
    const pending = await seedEmail(mailbox, 'm-catch', {
      subject: 'Interview invitation from Acme',
      snippet: 'Please join the interview',
      fromAddress: 'jobs@acme.example',
      fromName: 'Acme Recruiting',
      toAddress: 'ada@gmail.com',
      receivedAt: NOW,
      status: 'PROCESSING',
    });
    google.content.set('m-catch', content('m-catch'));
    await enqueuePendingEmailJobs(db, runtime.queues.emailProcess, mailbox.id);
    await waitFor(async () => {
      const row = await db.emailMessage.findUniqueOrThrow({ where: { id: pending.id } });
      return row.status === 'PROCESSED';
    }, 10_000);
    expect(google.contentCalls).toContain('m-catch');
    expect(
      JSON.stringify(await db.emailMessage.findUniqueOrThrow({ where: { id: pending.id } })),
    ).not.toContain(BODY_SECRET);
  }, 30_000);
});

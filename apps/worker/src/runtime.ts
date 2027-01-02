import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import {
  createAiClient,
  createGoogleClient,
  createTokenKeyring,
  toLoggableError,
  type AiClient,
  type GoogleClient,
  type Logger,
  type TokenKeyring,
} from '@peepo/core';
import type { Db } from '@peepo/db';
import { backfillProcessor } from './jobs/backfill.ts';
import { cleanupProcessor } from './jobs/cleanup.ts';
import { enqueuePendingEmailsForActiveMailboxes } from './jobs/catch-up.ts';
import { emailProcessProcessor, markEmailProcessFailed } from './jobs/process-email.ts';
import { syncSweepProcessor } from './jobs/sweep.ts';
import { mailboxSyncProcessor } from './jobs/sync.ts';
import { watchRenewProcessor } from './jobs/watch.ts';
import {
  DEFAULT_JOB_OPTIONS,
  DEFAULT_QUEUE_PREFIX,
  EMAIL_PROCESS_JOB_OPTIONS,
  QUEUES,
  SYNC_JOB_OPTIONS,
} from './queues.ts';

export interface RuntimeDeps {
  db: Db;
  logger: Logger;
  redisUrl: string;
  prefix?: string;
  google: GoogleClient;
  ai?: AiClient;
  extractModel?: string;
  tokenKeys: TokenKeyring;
  backfillMode: 'full' | 'priority';
  pubsubTopic?: string;
  sweepEveryMs?: number;
  now?: () => Date;
}

export interface WorkerRuntime {
  queues: {
    cleanup: Queue;
    mailboxBackfill: Queue;
    emailProcess: Queue;
    mailboxSync: Queue;
    watchRenew: Queue;
    syncSweep: Queue;
  };
  /** Registers repeatable schedules (idempotent upserts), then starts processing. */
  start(): Promise<void>;
  /** Stops taking new jobs, waits for active ones to finish, then closes Redis connections. */
  close(): Promise<void>;
}

/** Wires queues, workers and schedules together. main.ts and the integration tests both use it. */
export function createWorkerRuntime({
  db,
  logger,
  redisUrl,
  prefix = DEFAULT_QUEUE_PREFIX,
  google,
  ai = createAiClient({ provider: 'fake' }),
  extractModel = 'fake',
  tokenKeys,
  backfillMode,
  pubsubTopic,
  sweepEveryMs = 60_000,
  now = () => new Date(),
}: RuntimeDeps): WorkerRuntime {
  const connection: ConnectionOptions = { url: redisUrl };

  const cleanupQueue = new Queue(QUEUES.cleanup.name, {
    connection,
    prefix,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });
  const mailboxBackfillQueue = new Queue(QUEUES.mailboxBackfill.name, {
    connection,
    prefix,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });
  const emailProcessQueue = new Queue(QUEUES.emailProcess.name, {
    connection,
    prefix,
    defaultJobOptions: EMAIL_PROCESS_JOB_OPTIONS,
  });
  const mailboxSyncQueue = new Queue(QUEUES.mailboxSync.name, {
    connection,
    prefix,
    defaultJobOptions: SYNC_JOB_OPTIONS,
  });
  const watchRenewQueue = new Queue(QUEUES.watchRenew.name, {
    connection,
    prefix,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });
  const syncSweepQueue = new Queue(QUEUES.syncSweep.name, {
    connection,
    prefix,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });

  const shared = { db, google, ai, extractModel, tokenKeys, logger, now, pubsubTopic };

  const cleanupWorker = new Worker(QUEUES.cleanup.name, cleanupProcessor(db, logger), {
    connection,
    prefix,
    concurrency: 1,
    autorun: false,
  });
  const backfillWorker = new Worker(
    QUEUES.mailboxBackfill.name,
    backfillProcessor({
      ...shared,
      emailProcess: emailProcessQueue,
      mailboxBackfill: mailboxBackfillQueue,
      mailboxSync: mailboxSyncQueue,
      backfillMode,
    }),
    {
      connection,
      prefix,
      concurrency: 2,
      autorun: false,
    },
  );
  const emailWorker = new Worker(QUEUES.emailProcess.name, emailProcessProcessor(shared), {
    connection,
    prefix,
    concurrency: 10,
    limiter: { max: 20, duration: 1000 },
    autorun: false,
  });
  const syncWorker = new Worker(
    QUEUES.mailboxSync.name,
    mailboxSyncProcessor({
      ...shared,
      emailProcess: emailProcessQueue,
      mailboxSync: mailboxSyncQueue,
    }),
    {
      connection,
      prefix,
      concurrency: 5,
      autorun: false,
    },
  );
  const watchWorker = new Worker(QUEUES.watchRenew.name, watchRenewProcessor(shared), {
    connection,
    prefix,
    concurrency: 1,
    autorun: false,
  });
  const sweepWorker = new Worker(
    QUEUES.syncSweep.name,
    syncSweepProcessor({
      db,
      logger,
      now,
      mailboxSync: mailboxSyncQueue,
      emailProcess: emailProcessQueue,
    }),
    {
      connection,
      prefix,
      concurrency: 1,
      autorun: false,
    },
  );

  const workers = [
    cleanupWorker,
    backfillWorker,
    emailWorker,
    syncWorker,
    watchWorker,
    sweepWorker,
  ];
  for (const worker of workers) {
    worker.on('failed', (job, err) => {
      logger.error(
        {
          queue: worker.name,
          jobId: job?.id,
          attemptsMade: job?.attemptsMade,
          err: toLoggableError(err),
        },
        'job failed',
      );
      if (worker.name !== QUEUES.emailProcess.name || job === undefined) return;
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade < attempts) return;
      const payload = QUEUES.emailProcess.payload.safeParse(job.data);
      if (!payload.success) return;
      void markEmailProcessFailed(
        db,
        payload.data.emailMessageId,
        'retries_exhausted',
        now(),
      ).catch((markErr: unknown) => {
        logger.error({ err: toLoggableError(markErr) }, 'failed to mark email FAILED');
      });
    });
    worker.on('error', (err) => {
      logger.error({ queue: worker.name, err: toLoggableError(err) }, 'worker error');
    });
  }

  return {
    queues: {
      cleanup: cleanupQueue,
      mailboxBackfill: mailboxBackfillQueue,
      emailProcess: emailProcessQueue,
      mailboxSync: mailboxSyncQueue,
      watchRenew: watchRenewQueue,
      syncSweep: syncSweepQueue,
    },

    async start() {
      const cleanup = QUEUES.cleanup.schedule;
      await cleanupQueue.upsertJobScheduler(
        cleanup.id,
        { pattern: cleanup.pattern, tz: cleanup.tz },
        { name: QUEUES.cleanup.name, data: {}, opts: DEFAULT_JOB_OPTIONS },
      );
      const watch = QUEUES.watchRenew.schedule;
      await watchRenewQueue.upsertJobScheduler(
        watch.id,
        { pattern: watch.pattern, tz: watch.tz },
        { name: QUEUES.watchRenew.name, data: {}, opts: DEFAULT_JOB_OPTIONS },
      );
      await syncSweepQueue.upsertJobScheduler(
        'sync-sweep',
        { every: sweepEveryMs },
        { name: QUEUES.syncSweep.name, data: {}, opts: DEFAULT_JOB_OPTIONS },
      );
      for (const worker of workers) {
        void worker.run();
        await worker.waitUntilReady();
      }
      await enqueuePendingEmailsForActiveMailboxes(db, emailProcessQueue);
    },

    async close() {
      await Promise.all(workers.map((w) => w.close()));
      await Promise.all([
        cleanupQueue.close(),
        mailboxBackfillQueue.close(),
        emailProcessQueue.close(),
        mailboxSyncQueue.close(),
        watchRenewQueue.close(),
        syncSweepQueue.close(),
      ]);
    },
  };
}

export function tokenKeyringFromEnv(env: {
  TOKEN_ENC_CURRENT_VERSION: number;
  TOKEN_ENC_KEY_V1: string;
  TOKEN_ENC_KEY_V2?: string;
}): TokenKeyring {
  return createTokenKeyring({
    currentVersion: env.TOKEN_ENC_CURRENT_VERSION,
    v1: env.TOKEN_ENC_KEY_V1,
    ...(env.TOKEN_ENC_KEY_V2 === undefined ? {} : { v2: env.TOKEN_ENC_KEY_V2 }),
  });
}

export function googleFromEnv(env: {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
}): GoogleClient {
  return createGoogleClient({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
  });
}

export function aiFromEnv(env: {
  AI_PROVIDER: 'openai' | 'fake';
  OPENAI_API_KEY?: string;
  OPENAI_BASE_URL: string;
  OPENAI_TRIAGE_MODEL: string;
  OPENAI_EXTRACT_MODEL: string;
}): { ai: AiClient; extractModel: string } {
  return {
    ai: createAiClient({
      provider: env.AI_PROVIDER,
      apiKey: env.OPENAI_API_KEY,
      baseUrl: env.OPENAI_BASE_URL,
      triageModel: env.OPENAI_TRIAGE_MODEL,
      extractModel: env.OPENAI_EXTRACT_MODEL,
    }),
    extractModel: env.AI_PROVIDER === 'fake' ? 'fake' : env.OPENAI_EXTRACT_MODEL,
  };
}

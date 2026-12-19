import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import {
  createGoogleClient,
  createTokenKeyring,
  toLoggableError,
  type GoogleClient,
  type Logger,
  type TokenKeyring,
} from '@peepo/core';
import type { Db } from '@peepo/db';
import { backfillProcessor } from './jobs/backfill.ts';
import { cleanupProcessor } from './jobs/cleanup.ts';
import { emailProcessProcessor } from './jobs/process-email.ts';
import {
  DEFAULT_JOB_OPTIONS,
  DEFAULT_QUEUE_PREFIX,
  EMAIL_PROCESS_JOB_OPTIONS,
  QUEUES,
} from './queues.ts';

export interface RuntimeDeps {
  db: Db;
  logger: Logger;
  redisUrl: string;
  prefix?: string;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  backfillMode: 'full' | 'priority';
  now?: () => Date;
}

export interface WorkerRuntime {
  queues: {
    cleanup: Queue;
    mailboxBackfill: Queue;
    emailProcess: Queue;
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
  tokenKeys,
  backfillMode,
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

  const shared = { db, google, tokenKeys, logger, now };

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

  const workers = [cleanupWorker, backfillWorker, emailWorker];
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
    },

    async start() {
      const { id, pattern, tz } = QUEUES.cleanup.schedule;
      await cleanupQueue.upsertJobScheduler(
        id,
        { pattern, tz },
        { name: QUEUES.cleanup.name, data: {}, opts: DEFAULT_JOB_OPTIONS },
      );
      for (const worker of workers) {
        void worker.run();
        await worker.waitUntilReady();
      }
    },

    async close() {
      await Promise.all(workers.map((w) => w.close()));
      await Promise.all([
        cleanupQueue.close(),
        mailboxBackfillQueue.close(),
        emailProcessQueue.close(),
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

import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import { toLoggableError, type Logger } from '@peepo/core';
import type { Db } from '@peepo/db';
import { cleanupProcessor } from './jobs/cleanup.ts';
import { DEFAULT_JOB_OPTIONS, DEFAULT_QUEUE_PREFIX, QUEUES } from './queues.ts';

export interface RuntimeDeps {
  db: Db;
  logger: Logger;
  redisUrl: string;
  prefix?: string;
}

export interface WorkerRuntime {
  queues: { cleanup: Queue };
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
}: RuntimeDeps): WorkerRuntime {
  // BullMQ opens its own connections from these options and enforces
  // maxRetriesPerRequest: null on the blocking ones, as it requires.
  const connection: ConnectionOptions = { url: redisUrl };

  const cleanupQueue = new Queue(QUEUES.cleanup.name, {
    connection,
    prefix,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });
  const cleanupWorker = new Worker(QUEUES.cleanup.name, cleanupProcessor(db, logger), {
    connection,
    prefix,
    concurrency: 1,
    autorun: false,
  });

  const workers = [cleanupWorker];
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
    // Without a listener, a Redis error event would crash the process.
    worker.on('error', (err) => {
      logger.error({ queue: worker.name, err: toLoggableError(err) }, 'worker error');
    });
  }

  return {
    queues: { cleanup: cleanupQueue },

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
      // worker.close() without force lets the active job finish before resolving.
      await Promise.all(workers.map((w) => w.close()));
      await cleanupQueue.close();
    },
  };
}

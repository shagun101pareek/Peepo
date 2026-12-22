import { Queue, type ConnectionOptions } from 'bullmq';
import {
  DEFAULT_JOB_OPTIONS,
  DEFAULT_QUEUE_PREFIX,
  QUEUES,
  SYNC_JOB_OPTIONS,
  backfillJobId,
  mailboxSyncJobId,
  type BackfillPass,
} from '@peepo/core';
import { enqueueStableJob } from './enqueue.ts';

export interface ApiQueues {
  mailboxBackfill: Queue;
  mailboxSync: Queue;
  close(): Promise<void>;
}

export function createApiQueues(redisUrl: string, prefix = DEFAULT_QUEUE_PREFIX): ApiQueues {
  const connection: ConnectionOptions = { url: redisUrl };
  const mailboxBackfill = new Queue(QUEUES.mailboxBackfill.name, {
    connection,
    prefix,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });
  const mailboxSync = new Queue(QUEUES.mailboxSync.name, {
    connection,
    prefix,
    defaultJobOptions: SYNC_JOB_OPTIONS,
  });
  return {
    mailboxBackfill,
    mailboxSync,
    async close() {
      await Promise.all([mailboxBackfill.close(), mailboxSync.close()]);
    },
  };
}

export async function enqueueBackfill(
  queues: ApiQueues,
  mailboxId: string,
  pass: BackfillPass,
): Promise<void> {
  await enqueueStableJob(
    queues.mailboxBackfill,
    QUEUES.mailboxBackfill.name,
    { mailboxId, pass },
    {
      jobId: backfillJobId(mailboxId, pass),
      ...DEFAULT_JOB_OPTIONS,
    },
  );
}

export async function enqueueMailboxSync(queues: ApiQueues, mailboxId: string): Promise<void> {
  await enqueueStableJob(
    queues.mailboxSync,
    QUEUES.mailboxSync.name,
    { mailboxId },
    {
      jobId: mailboxSyncJobId(mailboxId),
      ...SYNC_JOB_OPTIONS,
    },
  );
}

/** BullMQ default job options shared with the worker registry. */
export { DEFAULT_JOB_OPTIONS };

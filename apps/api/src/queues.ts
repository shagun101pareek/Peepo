import { Queue, type ConnectionOptions } from 'bullmq';
import {
  DEFAULT_JOB_OPTIONS,
  DEFAULT_QUEUE_PREFIX,
  QUEUES,
  backfillJobId,
  type BackfillPass,
} from '@peepo/core';

export interface ApiQueues {
  mailboxBackfill: Queue;
  close(): Promise<void>;
}

export function createApiQueues(redisUrl: string, prefix = DEFAULT_QUEUE_PREFIX): ApiQueues {
  const connection: ConnectionOptions = { url: redisUrl };
  const mailboxBackfill = new Queue(QUEUES.mailboxBackfill.name, {
    connection,
    prefix,
    defaultJobOptions: DEFAULT_JOB_OPTIONS,
  });
  return {
    mailboxBackfill,
    async close() {
      await mailboxBackfill.close();
    },
  };
}

export async function enqueueBackfill(
  queues: ApiQueues,
  mailboxId: string,
  pass: BackfillPass,
): Promise<void> {
  await queues.mailboxBackfill.add(
    QUEUES.mailboxBackfill.name,
    { mailboxId, pass },
    {
      jobId: backfillJobId(mailboxId, pass),
      ...DEFAULT_JOB_OPTIONS,
    },
  );
}

/** BullMQ default job options shared with the worker registry. */
export { DEFAULT_JOB_OPTIONS };

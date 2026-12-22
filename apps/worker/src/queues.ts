import { UnrecoverableError, type Job, type JobsOptions } from 'bullmq';
import type { z } from 'zod';
import {
  DEFAULT_JOB_OPTIONS,
  DEFAULT_QUEUE_PREFIX,
  EMAIL_PROCESS_JOB_OPTIONS,
  QUEUES,
  SYNC_JOB_OPTIONS,
  backfillJobId,
  emailProcessJobId,
  mailboxSyncJobId,
} from '@peepo/core';

export {
  DEFAULT_JOB_OPTIONS,
  DEFAULT_QUEUE_PREFIX,
  EMAIL_PROCESS_JOB_OPTIONS,
  QUEUES,
  SYNC_JOB_OPTIONS,
  backfillJobId,
  emailProcessJobId,
  mailboxSyncJobId,
};

export type { JobsOptions };

/**
 * Validates a job's payload. A malformed payload will never succeed on retry, so it fails the job
 * permanently. The error names the bad fields only, never their values.
 */
export function parsePayload<S extends z.ZodType>(schema: S, job: Job): z.infer<S> {
  const result = schema.safeParse(job.data);
  if (result.success) return result.data;
  const fields = result.error.issues.map((i) => i.path.join('.') || '(root)').join(', ');
  throw new UnrecoverableError(`invalid payload for job ${job.name}: ${fields}`);
}

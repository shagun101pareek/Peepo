import { UnrecoverableError, type Job, type JobsOptions } from 'bullmq';
import { z } from 'zod';

/**
 * Central registry of queues: name, payload schema and default job options. Producers (the API,
 * from Phase 3) and this worker import names and schemas from here, never from string literals.
 * ARCHITECTURE.md §2 lists the queues that later phases add.
 */
export const QUEUES = {
  cleanup: {
    name: 'cleanup',
    payload: z.object({}).strict(),
    /** Daily at 03:00 UTC (ARCHITECTURE.md §2). */
    schedule: { id: 'cleanup-daily', pattern: '0 3 * * *', tz: 'UTC' },
  },
} as const;

/** Redis key prefix for every queue. Tests pass their own to stay isolated. */
export const DEFAULT_QUEUE_PREFIX = 'peepo';

/**
 * Keep a bounded history: enough to debug recent failures, without Redis growing forever
 * (it runs with noeviction, so unbounded growth would eventually reject writes).
 */
export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: { count: 100, age: 7 * 24 * 3600 },
  removeOnFail: { count: 1000, age: 30 * 24 * 3600 },
};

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

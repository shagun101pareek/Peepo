import { z } from 'zod';

/**
 * Central registry of queues: name, payload schema and default job options metadata.
 * Producers (API) and the worker import names and schemas from here, never from string literals.
 * BullMQ itself stays a dependency of api/worker only. Job option shapes match BullMQ's JobsOptions
 * without importing that package here.
 */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 60_000 },
  removeOnComplete: { count: 100, age: 7 * 24 * 3600 },
  removeOnFail: { count: 1000, age: 30 * 24 * 3600 },
};

export const EMAIL_PROCESS_JOB_OPTIONS = {
  attempts: 6,
  backoff: { type: 'exponential' as const, delay: 30_000 },
  removeOnComplete: { count: 100, age: 7 * 24 * 3600 },
  removeOnFail: { count: 1000, age: 30 * 24 * 3600 },
};

/**
 * Live sync reuses a stable job id per mailbox. Terminal jobs must free that id:
 * BullMQ ignores `add()` when a completed or failed job still holds it.
 */
export const SYNC_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: true,
};

export const QUEUES = {
  cleanup: {
    name: 'cleanup',
    payload: z.object({}).strict(),
    /** Daily at 03:00 UTC (ARCHITECTURE.md §2). */
    schedule: { id: 'cleanup-daily', pattern: '0 3 * * *', tz: 'UTC' },
  },
  mailboxBackfill: {
    name: 'mailbox-backfill',
    payload: z
      .object({
        mailboxId: z.uuid(),
        pass: z.enum(['A', 'B']),
      })
      .strict(),
  },
  emailProcess: {
    name: 'email-process',
    payload: z
      .object({
        emailMessageId: z.uuid(),
      })
      .strict(),
  },
  mailboxSync: {
    name: 'mailbox-sync',
    payload: z
      .object({
        mailboxId: z.uuid(),
      })
      .strict(),
  },
  watchRenew: {
    name: 'watch-renew',
    payload: z.object({}).strict(),
    schedule: { id: 'watch-renew-daily', pattern: '0 4 * * *', tz: 'UTC' },
  },
  syncSweep: {
    name: 'sync-sweep',
    payload: z.object({}).strict(),
  },
} as const;

/** Redis key prefix for every queue. Tests pass their own to stay isolated. */
export const DEFAULT_QUEUE_PREFIX = 'peepo';

/**
 * BullMQ forbids `:` in custom job ids (it is the Redis key separator).
 * ARCHITECTURE.md writes `backfill:<id>:<pass>`; we use `-` as the durable equivalent.
 */
export function backfillJobId(mailboxId: string, pass: 'A' | 'B'): string {
  return `backfill-${mailboxId}-${pass}`;
}

export function emailProcessJobId(emailMessageId: string): string {
  return `email-${emailMessageId}`;
}

export function mailboxSyncJobId(mailboxId: string): string {
  return `sync-${mailboxId}`;
}

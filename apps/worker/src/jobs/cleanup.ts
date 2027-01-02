import type { Job } from 'bullmq';
import type { Logger } from '@peepo/core';
import type { Db } from '@peepo/db';
import { QUEUES, parsePayload } from '../queues.ts';

/** Ignored rows stay long enough for idempotency and debugging, then they are deleted. */
export const IGNORED_EMAIL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface CleanupResult {
  expiredSessionsDeleted: number;
  ignoredEmailsDeleted: number;
}

/**
 * Daily retention job. Deletes expired sessions and IGNORED email rows older than 30 days.
 * Recruitment rows (`EXTRACTED`, `NEEDS_REVIEW`, `FAILED`, `PROCESSED`) are kept.
 * IGNORED rows already have subject, sender and snippet cleared.
 *
 * Idempotent: it deletes by condition, so running it twice, or concurrently, is harmless.
 */
export async function runCleanup(db: Db, now: Date = new Date()): Promise<CleanupResult> {
  const ignoredBefore = new Date(now.getTime() - IGNORED_EMAIL_RETENTION_MS);
  const sessions = await db.session.deleteMany({ where: { expiresAt: { lte: now } } });
  const ignored = await db.emailMessage.deleteMany({
    where: {
      status: 'IGNORED',
      OR: [
        { processedAt: { lte: ignoredBefore } },
        { processedAt: null, updatedAt: { lte: ignoredBefore } },
      ],
    },
  });
  return {
    expiredSessionsDeleted: sessions.count,
    ignoredEmailsDeleted: ignored.count,
  };
}

export function cleanupProcessor(db: Db, logger: Logger) {
  return async (job: Job): Promise<CleanupResult> => {
    parsePayload(QUEUES.cleanup.payload, job);
    const result = await runCleanup(db);
    logger.info({ queue: job.queueName, jobId: job.id, ...result }, 'cleanup done');
    return result;
  };
}

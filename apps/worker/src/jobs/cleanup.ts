import type { Job } from 'bullmq';
import type { Logger } from '@peepo/core';
import type { Db } from '@peepo/db';
import { QUEUES, parsePayload } from '../queues.ts';

export interface CleanupResult {
  expiredSessionsDeleted: number;
}

/**
 * Daily retention job. Phase 1 deletes expired sessions. Phase 3 adds the 30-day retention rule
 * for IGNORED email rows (ARCHITECTURE.md §18), once those rows exist.
 *
 * Idempotent: it deletes by condition, so running it twice, or concurrently, is harmless.
 */
export async function runCleanup(db: Db, now: Date = new Date()): Promise<CleanupResult> {
  const { count } = await db.session.deleteMany({ where: { expiresAt: { lte: now } } });
  return { expiredSessionsDeleted: count };
}

export function cleanupProcessor(db: Db, logger: Logger) {
  return async (job: Job): Promise<CleanupResult> => {
    parsePayload(QUEUES.cleanup.payload, job);
    const result = await runCleanup(db);
    logger.info({ queue: job.queueName, jobId: job.id, ...result }, 'cleanup done');
    return result;
  };
}

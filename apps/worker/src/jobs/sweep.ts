import type { Job, Queue } from 'bullmq';
import { QUEUES, SYNC_JOB_OPTIONS, mailboxSyncJobId, type Logger } from '@peepo/core';
import type { Db } from '@peepo/db';
import { enqueueStableJob } from '../enqueue.ts';
import { parsePayload } from '../queues.ts';
import { enqueuePendingEmailsForActiveMailboxes } from './catch-up.ts';

const STALE_SYNC_MS = 15 * 60_000;

export interface SweepDeps {
  db: Db;
  logger: Logger;
  now: () => Date;
  mailboxSync: Queue;
}

export interface SweepProcessorDeps extends SweepDeps {
  emailProcess: Queue;
}

export function syncSweepProcessor(deps: SweepProcessorDeps) {
  return async (job: Job) => {
    parsePayload(QUEUES.syncSweep.payload, job);
    const enqueued = await sweepMailboxes(deps);
    const emails = await enqueuePendingEmailsForActiveMailboxes(deps.db, deps.emailProcess);
    deps.logger.info({ enqueued, emails }, 'sync sweep done');
    return { enqueued, emails };
  };
}

export async function sweepMailboxes(deps: SweepDeps): Promise<number> {
  const now = deps.now();
  const staleBefore = new Date(now.getTime() - STALE_SYNC_MS);
  const rows = await deps.db.mailboxConnection.findMany({
    where: {
      status: 'ACTIVE',
      backfillCompletedAt: { not: null },
      backfillPass: null,
    },
    select: {
      id: true,
      subscriptionExpiresAt: true,
      syncRequestedAt: true,
      syncStartedAt: true,
      lastSyncedAt: true,
    },
  });

  let enqueued = 0;
  for (const row of rows) {
    const watchMissing =
      row.subscriptionExpiresAt === null || row.subscriptionExpiresAt.getTime() <= now.getTime();
    const requested =
      row.syncRequestedAt !== null &&
      (row.syncStartedAt === null || row.syncRequestedAt > row.syncStartedAt);
    const stale = row.lastSyncedAt === null || row.lastSyncedAt < staleBefore;
    if (!watchMissing && !requested && !stale) continue;
    await enqueueStableJob(
      deps.mailboxSync,
      QUEUES.mailboxSync.name,
      { mailboxId: row.id },
      { jobId: mailboxSyncJobId(row.id), ...SYNC_JOB_OPTIONS },
    );
    enqueued += 1;
  }
  return enqueued;
}

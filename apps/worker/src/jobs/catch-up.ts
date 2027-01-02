import type { Queue } from 'bullmq';
import {
  EMAIL_PROCESS_JOB_OPTIONS,
  EMAIL_PROCESS_PRIORITY,
  QUEUES,
  emailProcessJobId,
} from '@peepo/core';
import type { Db } from '@peepo/db';
import { enqueueStableJob } from '../enqueue.ts';

const CATCH_UP_STATUSES = ['PENDING', 'PROCESSING', 'EXTRACTED'] as const;

/**
 * Re-enqueues emails that still need triage/extraction or matching. Includes rows whose
 * metadata is already filled, PROCESSING rows left behind by a crash, and EXTRACTED rows
 * waiting for matching. Job ids stay stable.
 */
export async function enqueuePendingEmailJobs(
  db: Db,
  emailProcess: Queue,
  mailboxId: string,
  priority: number = EMAIL_PROCESS_PRIORITY.live,
): Promise<number> {
  const mailbox = await db.mailboxConnection.findUnique({
    where: { id: mailboxId },
    select: { status: true },
  });
  if (mailbox === null || mailbox.status !== 'ACTIVE') return 0;

  const rows = await db.emailMessage.findMany({
    where: { mailboxId, status: { in: [...CATCH_UP_STATUSES] } },
    select: { id: true },
  });
  for (const row of rows) {
    await enqueueStableJob(
      emailProcess,
      QUEUES.emailProcess.name,
      { emailMessageId: row.id },
      {
        jobId: emailProcessJobId(row.id),
        priority,
        ...EMAIL_PROCESS_JOB_OPTIONS,
      },
    );
  }
  return rows.length;
}

export async function enqueuePendingEmailsForActiveMailboxes(
  db: Db,
  emailProcess: Queue,
): Promise<number> {
  const mailboxes = await db.mailboxConnection.findMany({
    where: { status: 'ACTIVE' },
    select: { id: true },
  });
  let enqueued = 0;
  for (const mailbox of mailboxes) {
    enqueued += await enqueuePendingEmailJobs(db, emailProcess, mailbox.id);
  }
  return enqueued;
}

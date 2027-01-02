import { UnrecoverableError, type Job, type Queue } from 'bullmq';
import {
  DEFAULT_JOB_OPTIONS,
  EMAIL_PROCESS_JOB_OPTIONS,
  EMAIL_PROCESS_PRIORITY,
  GoogleApiError,
  MailboxReauthError,
  QUEUES,
  SYNC_JOB_OPTIONS,
  accessTokenForMailboxId,
  backfillJobId,
  backfillPassQuery,
  createPrismaMailboxTokenStore,
  emailProcessJobId,
  mailboxSyncJobId,
  type BackfillPass,
  type GoogleClient,
  type Logger,
  type MailboxTokenDeps,
  type TokenKeyring,
} from '@peepo/core';
import type { Db } from '@peepo/db';
import { enqueueStableJob } from '../enqueue.ts';
import { enqueuePendingEmailJobs } from './catch-up.ts';
import { parsePayload } from '../queues.ts';

const LEASE_MS = 2 * 60_000;
const PAGE_SIZE = 100;

export interface BackfillDeps {
  db: Db;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  logger: Logger;
  now: () => Date;
  emailProcess: Queue;
  mailboxBackfill: Queue;
  mailboxSync: Queue;
  backfillMode: 'full' | 'priority';
}

function asTokenDeps(deps: BackfillDeps): MailboxTokenDeps {
  return {
    store: createPrismaMailboxTokenStore(deps.db),
    google: deps.google,
    tokenKeys: deps.tokenKeys,
    logger: deps.logger,
    now: deps.now,
  };
}

export function backfillProcessor(deps: BackfillDeps) {
  return async (job: Job) => {
    const payload = parsePayload(QUEUES.mailboxBackfill.payload, job);
    await runBackfill(deps, payload.mailboxId, payload.pass);
  };
}

export async function runBackfill(
  deps: BackfillDeps,
  mailboxId: string,
  pass: BackfillPass,
): Promise<void> {
  const now = deps.now();
  const leased = await acquireLease(deps.db, mailboxId, now);
  if (!leased) {
    deps.logger.info({ mailboxId, pass }, 'backfill lease held; exiting');
    return;
  }

  try {
    const mailbox = await deps.db.mailboxConnection.findUnique({ where: { id: mailboxId } });
    if (mailbox === null || mailbox.status !== 'ACTIVE') {
      deps.logger.info({ mailboxId }, 'backfill skipped: mailbox not active');
      return;
    }
    if (mailbox.backfillFrom === null) {
      throw new UnrecoverableError('backfillFrom missing');
    }

    const accessToken = await accessTokenForMailboxId(asTokenDeps(deps), mailboxId);
    let pageToken =
      mailbox.backfillPass === pass && mailbox.backfillPageToken ? mailbox.backfillPageToken : null;

    await deps.db.mailboxConnection.update({
      where: { id: mailboxId },
      data: { backfillPass: pass, syncState: 'SYNCING' },
    });

    const q = backfillPassQuery(pass, mailbox.backfillFrom);
    const priority = EMAIL_PROCESS_PRIORITY[pass];

    for (;;) {
      const current = await deps.db.mailboxConnection.findUnique({ where: { id: mailboxId } });
      if (current === null || current.status !== 'ACTIVE') return;

      const page = await deps.google.listMessages(accessToken, {
        q,
        pageToken,
        maxResults: PAGE_SIZE,
      });

      if (page.messages.length > 0) {
        const createdIds = await insertListedMessages(deps.db, mailbox, page.messages);
        for (const id of createdIds) {
          await deps.emailProcess.add(
            QUEUES.emailProcess.name,
            { emailMessageId: id },
            {
              jobId: emailProcessJobId(id),
              priority,
              ...EMAIL_PROCESS_JOB_OPTIONS,
            },
          );
        }
      }

      pageToken = page.nextPageToken;
      await deps.db.mailboxConnection.update({
        where: { id: mailboxId },
        data: {
          backfillPageToken: pageToken,
          syncLeaseUntil: new Date(deps.now().getTime() + LEASE_MS),
        },
      });

      if (pageToken === null) break;
    }

    if (pass === 'A' && deps.backfillMode === 'full') {
      await deps.db.mailboxConnection.update({
        where: { id: mailboxId },
        data: {
          backfillPass: 'B',
          backfillPageToken: null,
          syncLeaseUntil: null,
        },
      });
      await deps.mailboxBackfill.add(
        QUEUES.mailboxBackfill.name,
        { mailboxId, pass: 'B' },
        { jobId: backfillJobId(mailboxId, 'B'), ...DEFAULT_JOB_OPTIONS },
      );
      return;
    }

    await completeBackfill(deps.db, mailboxId, deps.now());
    await enqueuePendingEmailJobs(
      deps.db,
      deps.emailProcess,
      mailboxId,
      EMAIL_PROCESS_PRIORITY[pass],
    );
    await enqueueStableJob(
      deps.mailboxSync,
      QUEUES.mailboxSync.name,
      { mailboxId },
      { jobId: mailboxSyncJobId(mailboxId), ...SYNC_JOB_OPTIONS },
    );
  } catch (err) {
    if (err instanceof MailboxReauthError) {
      throw new UnrecoverableError('mailbox reauth required');
    }
    if (err instanceof GoogleApiError && err.kind === 'invalid_grant') {
      throw new UnrecoverableError('gmail invalid_grant');
    }
    if (err instanceof GoogleApiError && (err.kind === 'permanent' || err.kind === 'not_found')) {
      throw new UnrecoverableError(`gmail ${err.kind}`);
    }
    throw err;
  } finally {
    await deps.db.mailboxConnection
      .update({
        where: { id: mailboxId },
        data: { syncLeaseUntil: null },
      })
      .catch(() => undefined);
  }
}

async function acquireLease(db: Db, mailboxId: string, now: Date): Promise<boolean> {
  const result = await db.mailboxConnection.updateMany({
    where: {
      id: mailboxId,
      OR: [{ syncLeaseUntil: null }, { syncLeaseUntil: { lt: now } }],
    },
    data: {
      syncLeaseUntil: new Date(now.getTime() + LEASE_MS),
      syncStartedAt: now,
      syncState: 'SYNCING',
    },
  });
  return result.count === 1;
}

/**
 * Inserts listed ids; returns row ids that are still PENDING or PROCESSING.
 * Unique constraint absorbs duplicates from pass B or retries. Metadata-filled
 * PENDING rows are included so catch-up can finish triage and extraction.
 */
async function insertListedMessages(
  db: Db,
  mailbox: { id: string; userId: string },
  messages: { id: string; threadId: string }[],
): Promise<string[]> {
  if (messages.length === 0) return [];
  await db.emailMessage.createMany({
    data: messages.map((m) => ({
      userId: mailbox.userId,
      mailboxId: mailbox.id,
      providerMessageId: m.id,
      providerThreadId: m.threadId,
      status: 'PENDING' as const,
    })),
    skipDuplicates: true,
  });
  const rows = await db.emailMessage.findMany({
    where: {
      mailboxId: mailbox.id,
      providerMessageId: { in: messages.map((m) => m.id) },
      status: { in: ['PENDING', 'PROCESSING'] },
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

async function completeBackfill(db: Db, mailboxId: string, now: Date): Promise<void> {
  await db.mailboxConnection.update({
    where: { id: mailboxId },
    data: {
      backfillCompletedAt: now,
      lastSyncedAt: now,
      backfillPass: null,
      backfillPageToken: null,
      syncState: 'IDLE',
      syncLeaseUntil: null,
    },
  });
}

// Logger kept on deps for structured job logs.
export type { Logger };

import { UnrecoverableError, type Job, type Queue } from 'bullmq';
import {
  EMAIL_PROCESS_JOB_OPTIONS,
  EMAIL_PROCESS_PRIORITY,
  GoogleApiError,
  MailboxReauthError,
  QUEUES,
  SYNC_JOB_OPTIONS,
  accessTokenForMailboxId,
  backfillBaseQuery,
  createPrismaMailboxTokenStore,
  emailProcessJobId,
  mailboxSyncJobId,
  planHistoryIngest,
  type GoogleClient,
  type Logger,
  type MailboxTokenDeps,
  type TokenKeyring,
} from '@peepo/core';
import type { Db } from '@peepo/db';
import { enqueueStableJob } from '../enqueue.ts';
import { enqueuePendingEmailJobs } from './catch-up.ts';
import { parsePayload } from '../queues.ts';
import {
  MAILBOX_LEASE_MS,
  acquireMailboxLease,
  refreshMailboxLease,
  releaseMailboxLease,
} from './lease.ts';
import { registerMailboxWatch } from './watch.ts';

const PAGE_SIZE = 100;

export interface SyncDeps {
  db: Db;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  logger: Logger;
  now: () => Date;
  emailProcess: Queue;
  mailboxSync: Queue;
  pubsubTopic?: string;
}

function asTokenDeps(deps: SyncDeps): MailboxTokenDeps {
  return {
    store: createPrismaMailboxTokenStore(deps.db),
    google: deps.google,
    tokenKeys: deps.tokenKeys,
    logger: deps.logger,
    now: deps.now,
  };
}

export function mailboxSyncProcessor(deps: SyncDeps) {
  return async (job: Job) => {
    const payload = parsePayload(QUEUES.mailboxSync.payload, job);
    await runMailboxSync(deps, payload.mailboxId);
  };
}

export async function runMailboxSync(deps: SyncDeps, mailboxId: string): Promise<void> {
  const mailbox = await deps.db.mailboxConnection.findUnique({ where: { id: mailboxId } });
  if (mailbox === null || mailbox.status !== 'ACTIVE') {
    deps.logger.info({ mailboxId }, 'sync skipped: mailbox not active');
    return;
  }
  if (mailbox.backfillCompletedAt === null || mailbox.backfillPass !== null) {
    deps.logger.info({ mailboxId }, 'sync skipped: listing not drained');
    return;
  }
  if (mailbox.syncCursor === null) {
    deps.logger.info({ mailboxId }, 'sync skipped: missing cursor');
    return;
  }

  const leased = await acquireMailboxLease(deps.db, mailboxId, deps.now());
  if (!leased) {
    deps.logger.info({ mailboxId }, 'sync lease held; exiting');
    return;
  }

  try {
    const current = await deps.db.mailboxConnection.findUniqueOrThrow({ where: { id: mailboxId } });
    if (current.status !== 'ACTIVE') return;
    try {
      await registerMailboxWatch(deps, mailboxId);
    } catch (err) {
      if (err instanceof UnrecoverableError) throw err;
      deps.logger.info({ mailboxId }, 'watch failed; continuing catch-up from stored cursor');
    }
    const afterWatch = await deps.db.mailboxConnection.findUniqueOrThrow({
      where: { id: mailboxId },
    });
    if (afterWatch.syncCursor !== current.syncCursor) {
      throw new UnrecoverableError('watch must not change syncCursor');
    }
    if (afterWatch.syncState === 'FULL_SYNC_REQUIRED') {
      await recoverExpiredCursor(deps, afterWatch);
      return;
    }
    await syncFromCursor(deps, afterWatch);
  } catch (err) {
    if (err instanceof MailboxReauthError) {
      throw new UnrecoverableError('mailbox reauth required');
    }
    if (err instanceof GoogleApiError && err.kind === 'invalid_grant') {
      throw new UnrecoverableError('gmail invalid_grant');
    }
    if (err instanceof GoogleApiError && err.kind === 'permanent') {
      throw new UnrecoverableError('gmail permanent');
    }
    throw err;
  } finally {
    await releaseMailboxLease(deps.db, mailboxId);
  }
}

async function syncFromCursor(
  deps: SyncDeps,
  mailbox: {
    id: string;
    userId: string;
    syncCursor: string | null;
    syncStartedAt: Date | null;
  },
): Promise<void> {
  const startHistoryId = mailbox.syncCursor;
  if (startHistoryId === null) return;

  const accessToken = await accessTokenForMailboxId(asTokenDeps(deps), mailbox.id);
  let pageToken: string | null = null;

  for (;;) {
    const live = await deps.db.mailboxConnection.findUnique({ where: { id: mailbox.id } });
    if (live === null || live.status !== 'ACTIVE') return;

    let page;
    try {
      page = await deps.google.listHistory(accessToken, {
        startHistoryId,
        pageToken,
        maxResults: PAGE_SIZE,
      });
    } catch (err) {
      if (err instanceof GoogleApiError && err.kind === 'not_found') {
        await deps.db.mailboxConnection.update({
          where: { id: mailbox.id },
          data: { syncState: 'FULL_SYNC_REQUIRED', lastErrorCode: 'history_expired' },
        });
        const refreshed = await deps.db.mailboxConnection.findUniqueOrThrow({
          where: { id: mailbox.id },
        });
        await recoverExpiredCursor(deps, refreshed);
        return;
      }
      throw err;
    }

    const plan = planHistoryIngest(page.history);
    if (plan.upsert.length > 0) {
      const pendingIds = await insertListedMessages(deps.db, mailbox, plan.upsert);
      await enqueueMetadataJobs(deps, pendingIds);
    }
    if (plan.deleted.length > 0) {
      await markDeletedPending(deps.db, mailbox.id, plan.deleted);
    }

    pageToken = page.nextPageToken;
    await refreshMailboxLease(deps.db, mailbox.id, deps.now());
    if (pageToken !== null) continue;

    const finishedAt = deps.now();
    await deps.db.mailboxConnection.update({
      where: { id: mailbox.id },
      data: {
        syncCursor: page.historyId,
        lastSyncedAt: finishedAt,
        syncState: 'IDLE',
        lastErrorCode: null,
      },
    });
    await enqueuePendingEmailJobs(deps.db, deps.emailProcess, mailbox.id);
    await reenqueueIfRequested(deps, mailbox.id);
    return;
  }
}

async function recoverExpiredCursor(
  deps: SyncDeps,
  mailbox: {
    id: string;
    userId: string;
    lastSyncedAt: Date | null;
    backfillFrom: Date | null;
  },
): Promise<void> {
  const accessToken = await accessTokenForMailboxId(asTokenDeps(deps), mailbox.id);
  const from =
    mailbox.lastSyncedAt !== null
      ? new Date(mailbox.lastSyncedAt.getTime() - 24 * 60 * 60 * 1000)
      : (mailbox.backfillFrom ?? new Date(deps.now().getTime() - 24 * 60 * 60 * 1000));

  let pageToken: string | null = null;
  const q = backfillBaseQuery(from);
  for (;;) {
    const live = await deps.db.mailboxConnection.findUnique({ where: { id: mailbox.id } });
    if (live === null || live.status !== 'ACTIVE') return;
    const page = await deps.google.listMessages(accessToken, {
      q,
      pageToken,
      maxResults: PAGE_SIZE,
    });
    if (page.messages.length > 0) {
      const pendingIds = await insertListedMessages(deps.db, mailbox, page.messages);
      await enqueueMetadataJobs(deps, pendingIds);
    }
    pageToken = page.nextPageToken;
    await refreshMailboxLease(deps.db, mailbox.id, deps.now());
    if (pageToken === null) break;
  }

  const profile = await deps.google.gmailProfile(accessToken);
  const finishedAt = deps.now();
  await deps.db.mailboxConnection.update({
    where: { id: mailbox.id },
    data: {
      syncCursor: profile.historyId,
      lastSyncedAt: finishedAt,
      syncState: 'IDLE',
      lastErrorCode: null,
    },
  });
  await enqueuePendingEmailJobs(deps.db, deps.emailProcess, mailbox.id);
  await reenqueueIfRequested(deps, mailbox.id);
}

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

async function enqueueMetadataJobs(deps: SyncDeps, emailMessageIds: string[]): Promise<void> {
  for (const id of emailMessageIds) {
    await enqueueStableJob(
      deps.emailProcess,
      QUEUES.emailProcess.name,
      { emailMessageId: id },
      {
        jobId: emailProcessJobId(id),
        priority: EMAIL_PROCESS_PRIORITY.live,
        ...EMAIL_PROCESS_JOB_OPTIONS,
      },
    );
  }
}

async function markDeletedPending(db: Db, mailboxId: string, providerIds: string[]): Promise<void> {
  await db.emailMessage.updateMany({
    where: {
      mailboxId,
      providerMessageId: { in: providerIds },
      status: { in: ['PENDING', 'PROCESSING'] },
      subject: null,
      fromAddress: null,
      snippet: null,
    },
    data: {
      status: 'IGNORED',
      lastErrorCode: 'message_not_found',
      processedAt: new Date(),
    },
  });
}

async function reenqueueIfRequested(deps: SyncDeps, mailboxId: string): Promise<void> {
  const row = await deps.db.mailboxConnection.findUnique({ where: { id: mailboxId } });
  if (row === null || row.status !== 'ACTIVE') return;
  if (
    row.syncRequestedAt !== null &&
    row.syncStartedAt !== null &&
    row.syncRequestedAt > row.syncStartedAt
  ) {
    await enqueueStableJob(
      deps.mailboxSync,
      QUEUES.mailboxSync.name,
      { mailboxId },
      { jobId: mailboxSyncJobId(mailboxId), ...SYNC_JOB_OPTIONS },
    );
  }
}

export { MAILBOX_LEASE_MS };
export type { Logger };

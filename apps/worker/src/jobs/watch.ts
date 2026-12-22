import { UnrecoverableError, type Job } from 'bullmq';
import {
  GoogleApiError,
  MailboxReauthError,
  QUEUES,
  accessTokenForMailboxId,
  createPrismaMailboxTokenStore,
  type GoogleClient,
  type Logger,
  type MailboxTokenDeps,
  type TokenKeyring,
} from '@peepo/core';
import type { Db } from '@peepo/db';
import { parsePayload } from '../queues.ts';

const RENEW_WITHIN_MS = 48 * 60 * 60 * 1000;

export interface WatchDeps {
  db: Db;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  logger: Logger;
  now: () => Date;
  pubsubTopic?: string;
}

function asTokenDeps(deps: WatchDeps): MailboxTokenDeps {
  return {
    store: createPrismaMailboxTokenStore(deps.db),
    google: deps.google,
    tokenKeys: deps.tokenKeys,
    logger: deps.logger,
    now: deps.now,
  };
}

/**
 * Registers or renews a Gmail watch. Persists expiration only. The watch response
 * historyId is the mailbox's current position and must never replace syncCursor.
 */
export async function registerMailboxWatch(deps: WatchDeps, mailboxId: string): Promise<boolean> {
  if (deps.pubsubTopic === undefined) return false;
  const mailbox = await deps.db.mailboxConnection.findUnique({ where: { id: mailboxId } });
  if (mailbox === null || mailbox.status !== 'ACTIVE') return false;
  if (mailbox.backfillCompletedAt === null || mailbox.backfillPass !== null) return false;

  try {
    const accessToken = await accessTokenForMailboxId(asTokenDeps(deps), mailboxId);
    const watch = await deps.google.watchMailbox(accessToken, { topicName: deps.pubsubTopic });
    await deps.db.mailboxConnection.update({
      where: { id: mailboxId },
      data: { subscriptionExpiresAt: watch.expiration },
    });
    deps.logger.info({ mailboxId }, 'gmail watch registered');
    return true;
  } catch (err) {
    if (err instanceof MailboxReauthError) {
      throw new UnrecoverableError('mailbox reauth required');
    }
    if (err instanceof GoogleApiError && err.kind === 'invalid_grant') {
      throw new UnrecoverableError('gmail invalid_grant');
    }
    deps.logger.info({ mailboxId }, 'gmail watch registration failed');
    if (err instanceof GoogleApiError && err.kind === 'permanent') {
      throw new UnrecoverableError('gmail permanent');
    }
    throw err;
  }
}

export function watchRenewProcessor(deps: WatchDeps) {
  return async (job: Job) => {
    parsePayload(QUEUES.watchRenew.payload, job);
    await renewExpiringWatches(deps);
  };
}

export async function renewExpiringWatches(deps: WatchDeps): Promise<number> {
  if (deps.pubsubTopic === undefined) return 0;
  const cutoff = new Date(deps.now().getTime() + RENEW_WITHIN_MS);
  const rows = await deps.db.mailboxConnection.findMany({
    where: {
      status: 'ACTIVE',
      backfillCompletedAt: { not: null },
      backfillPass: null,
      OR: [{ subscriptionExpiresAt: null }, { subscriptionExpiresAt: { lte: cutoff } }],
    },
    select: { id: true, syncCursor: true },
  });
  let renewed = 0;
  for (const row of rows) {
    const before = row.syncCursor;
    await registerMailboxWatch(deps, row.id);
    const after = await deps.db.mailboxConnection.findUnique({ where: { id: row.id } });
    if (after?.syncCursor !== before) {
      throw new Error('watch renewal must not change syncCursor');
    }
    renewed += 1;
  }
  return renewed;
}

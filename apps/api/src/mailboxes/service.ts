import {
  asBytes,
  accessTokenForMailbox as accessTokenForMailboxCore,
  backfillJobId,
  mailboxSyncJobId,
  createPrismaMailboxTokenStore,
  decryptToken,
  encryptToken,
  hasGmailReadonly,
  MailboxReauthError,
  notFound,
  type GoogleClient,
  type Logger,
  type MailboxTokenDeps,
  type OAuthTokenSet,
  type TokenKeyring,
} from '@peepo/core';
import { Prisma, type Db } from '@peepo/db';
import type { MailboxConnectionView, MailboxSummary } from '@peepo/shared';
import { OAuthFlowError } from '../auth/flow-error.ts';
import { enqueueBackfill, enqueueMailboxSync, type ApiQueues } from '../queues.ts';

export { MailboxReauthError };

/** v1 product limit. The database unique key on (userId, provider) enforces it under concurrency. */
export const MAX_MAILBOXES_PER_USER = 1;

export interface MailboxDeps {
  db: Db;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  logger: Logger;
  now: () => Date;
  queues?: ApiQueues;
  backfillDays?: 30 | 60 | 90;
  backfillMode?: 'full' | 'priority';
}

function tokenDeps(deps: MailboxDeps): MailboxTokenDeps {
  return {
    store: createPrismaMailboxTokenStore(deps.db),
    google: deps.google,
    tokenKeys: deps.tokenKeys,
    logger: deps.logger,
    now: deps.now,
  };
}

export async function accessTokenForMailbox(
  deps: MailboxDeps,
  userId: string,
  mailboxId: string,
): Promise<string> {
  return accessTokenForMailboxCore(tokenDeps(deps), userId, mailboxId);
}

export async function listMailboxes(db: Db, userId: string): Promise<MailboxConnectionView[]> {
  const rows = await db.mailboxConnection.findMany({
    where: { userId },
    orderBy: { connectedAt: 'asc' },
    select: publicColumns,
  });
  return rows.map(toView);
}

export async function getMailbox(
  db: Db,
  userId: string,
  id: string,
): Promise<MailboxConnectionView> {
  const row = await db.mailboxConnection.findFirst({
    where: { id, userId },
    select: publicColumns,
  });
  if (row === null) throw notFound();
  return toView(row);
}

export function summariesOf(rows: MailboxConnectionView[]): MailboxSummary[] {
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    status: row.status,
    emailAddress: row.emailAddress,
    lastSyncedAt: row.lastSyncedAt,
  }));
}

/**
 * Stores a Gmail consent on the user's single mailbox row.
 * A refresh token is required the first time. A later consent may omit one; the stored one is kept.
 * When syncCursor is null, starts historical import after tokens are stored.
 */
export async function connectGmail(
  deps: MailboxDeps,
  userId: string,
  tokens: OAuthTokenSet,
): Promise<void> {
  if (!hasGmailReadonly(tokens.scopes)) {
    if (tokens.refreshToken) await deps.google.revoke(tokens.refreshToken);
    else await deps.google.revoke(tokens.accessToken);
    throw new OAuthFlowError('denied');
  }
  const profile = await deps.google.gmailProfile(tokens.accessToken);
  const existing = await deps.db.mailboxConnection.findUnique({
    where: { userId_provider: { userId, provider: 'GMAIL' } },
  });
  const others = await deps.db.mailboxConnection.count({
    where: { userId, provider: 'GMAIL', ...(existing ? { id: { not: existing.id } } : {}) },
  });
  if (others >= MAX_MAILBOXES_PER_USER) {
    await revokeGrant(deps.google, tokens);
    throw new OAuthFlowError('in_use');
  }
  if (
    existing &&
    existing.emailAddress !== profile.emailAddress &&
    existing.status !== 'DISCONNECTED'
  ) {
    await revokeGrant(deps.google, tokens);
    throw new OAuthFlowError('switch');
  }
  const taken = await deps.db.mailboxConnection.findUnique({
    where: { provider_emailAddress: { provider: 'GMAIL', emailAddress: profile.emailAddress } },
  });
  if (taken && taken.userId !== userId) {
    await revokeGrant(deps.google, tokens);
    throw new OAuthFlowError('in_use');
  }

  const refreshPlain = tokens.refreshToken ?? decryptRefresh(existing, deps.tokenKeys);
  if (refreshPlain === null) {
    await revokeGrant(deps.google, tokens);
    throw new OAuthFlowError('unavailable');
  }

  const now = deps.now();
  let createdId: string | undefined;
  let mailboxId: string;
  try {
    const row =
      existing ??
      (await deps.db.mailboxConnection.create({
        data: {
          userId,
          provider: 'GMAIL',
          emailAddress: profile.emailAddress,
          status: 'ACTIVE',
          scopes: tokens.scopes,
        },
      }));
    if (!existing) createdId = row.id;
    mailboxId = row.id;
    const access = encryptToken(tokens.accessToken, row.id, deps.tokenKeys);
    const refresh = encryptToken(refreshPlain, row.id, deps.tokenKeys);
    await deps.db.mailboxConnection.update({
      where: { id: row.id },
      data: {
        emailAddress: profile.emailAddress,
        status: 'ACTIVE',
        scopes: tokens.scopes,
        accessTokenEnc: asBytes(access.ciphertext),
        refreshTokenEnc: asBytes(refresh.ciphertext),
        accessTokenExpiresAt: tokens.expiresAt,
        tokenKeyVersion: access.keyVersion,
        lastErrorCode: null,
        disconnectedAt: null,
        connectedAt:
          existing === null || existing.status === 'DISCONNECTED' ? now : existing.connectedAt,
      },
    });
  } catch (err) {
    if (createdId !== undefined) {
      await deps.db.mailboxConnection.delete({ where: { id: createdId } }).catch(() => undefined);
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      await revokeGrant(deps.google, tokens);
      throw new OAuthFlowError('in_use');
    }
    throw err;
  }

  const after = await deps.db.mailboxConnection.findUniqueOrThrow({ where: { id: mailboxId } });
  if (after.syncCursor === null) {
    await startMailboxImport(deps, userId, mailboxId, {});
  } else if (after.backfillCompletedAt === null) {
    await resumeMailboxImport(deps, mailboxId);
  } else if (deps.queues) {
    await enqueueMailboxSync(deps.queues, mailboxId);
  }
}

/** Starts or restarts a historical import for an owned mailbox. */
export async function startMailboxImport(
  deps: MailboxDeps,
  userId: string,
  mailboxId: string,
  options: { days?: 30 | 60 | 90 },
): Promise<MailboxConnectionView> {
  const row = await deps.db.mailboxConnection.findFirst({ where: { id: mailboxId, userId } });
  if (row === null) throw notFound();
  if (row.status !== 'ACTIVE') throw notFound();

  const days = options.days ?? deps.backfillDays ?? 60;
  const now = deps.now();
  const backfillFrom = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

  let syncCursor = row.syncCursor;
  if (syncCursor === null) {
    const accessToken = await accessTokenForMailboxCore(tokenDeps(deps), userId, mailboxId);
    const profile = await deps.google.gmailProfile(accessToken);
    syncCursor = profile.historyId;
  }

  await deps.db.mailboxConnection.update({
    where: { id: mailboxId },
    data: {
      syncCursor,
      backfillDays: days,
      backfillFrom,
      backfillCompletedAt: null,
      backfillPass: 'A',
      backfillPageToken: null,
      syncState: 'SYNCING',
      syncLeaseUntil: null,
      lastErrorCode: null,
    },
  });

  if (deps.queues) {
    await enqueueBackfill(deps.queues, mailboxId, 'A');
  }

  return getMailbox(deps.db, userId, mailboxId);
}

async function resumeMailboxImport(deps: MailboxDeps, mailboxId: string): Promise<void> {
  const row = await deps.db.mailboxConnection.findUnique({ where: { id: mailboxId } });
  if (row === null || row.status !== 'ACTIVE' || row.backfillCompletedAt !== null) return;
  const pass = row.backfillPass === 'B' ? 'B' : 'A';
  await deps.db.mailboxConnection.update({
    where: { id: mailboxId },
    data: { syncState: 'SYNCING', backfillPass: pass },
  });
  if (deps.queues) {
    await enqueueBackfill(deps.queues, mailboxId, pass);
  }
}

/** Revokes the grant at Google when possible, then deletes the tokens locally. */
export async function disconnectMailbox(
  deps: MailboxDeps,
  userId: string,
  id: string,
  options: { purge?: boolean } = {},
): Promise<void> {
  const row = await deps.db.mailboxConnection.findFirst({ where: { id, userId } });
  if (row === null) throw notFound();
  try {
    const accessToken = await accessTokenForMailboxCore(tokenDeps(deps), userId, row.id);
    await deps.google.stopMailbox(accessToken);
  } catch {
    // Stopping the watch is best effort. Local disconnect still proceeds.
  }
  const refresh = decryptRefresh(row, deps.tokenKeys);
  if (refresh) await deps.google.revoke(refresh);

  if (options.purge) {
    await deps.db.emailMessage.deleteMany({ where: { mailboxId: row.id, userId } });
  }

  if (deps.queues) {
    await deps.queues.mailboxBackfill.remove(backfillJobId(row.id, 'A')).catch(() => undefined);
    await deps.queues.mailboxBackfill.remove(backfillJobId(row.id, 'B')).catch(() => undefined);
    await deps.queues.mailboxSync.remove(mailboxSyncJobId(row.id)).catch(() => undefined);
  }

  await deps.db.mailboxConnection.update({
    where: { id: row.id },
    data: {
      status: 'DISCONNECTED',
      accessTokenEnc: null,
      refreshTokenEnc: null,
      accessTokenExpiresAt: null,
      disconnectedAt: deps.now(),
      lastErrorCode: null,
      scopes: [],
      syncState: 'IDLE',
      syncLeaseUntil: null,
      backfillPass: null,
      backfillPageToken: null,
      subscriptionExpiresAt: null,
    },
  });
}

async function revokeGrant(google: GoogleClient, tokens: OAuthTokenSet): Promise<void> {
  await google.revoke(tokens.refreshToken ?? tokens.accessToken);
}

function decryptRefresh(
  row: { id: string; tokenKeyVersion: number; refreshTokenEnc: Uint8Array | null } | null,
  keys: TokenKeyring,
): string | null {
  if (row?.refreshTokenEnc == null) return null;
  try {
    return decryptToken(Buffer.from(row.refreshTokenEnc), row.tokenKeyVersion, row.id, keys);
  } catch {
    return null;
  }
}

const publicColumns = {
  id: true,
  provider: true,
  emailAddress: true,
  status: true,
  scopes: true,
  connectedAt: true,
  disconnectedAt: true,
  lastSyncedAt: true,
  subscriptionExpiresAt: true,
  backfillDays: true,
  backfillFrom: true,
  backfillCompletedAt: true,
} as const;

type PublicRow = {
  id: string;
  provider: MailboxConnectionView['provider'];
  emailAddress: string;
  status: MailboxConnectionView['status'];
  scopes: string[];
  connectedAt: Date;
  disconnectedAt: Date | null;
  lastSyncedAt: Date | null;
  subscriptionExpiresAt: Date | null;
  backfillDays: number | null;
  backfillFrom: Date | null;
  backfillCompletedAt: Date | null;
};

function toView(row: PublicRow): MailboxConnectionView {
  return {
    id: row.id,
    provider: row.provider,
    emailAddress: row.emailAddress,
    status: row.status,
    scopes: row.scopes,
    connectedAt: row.connectedAt.toISOString(),
    disconnectedAt: row.disconnectedAt?.toISOString() ?? null,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
    subscriptionExpiresAt: row.subscriptionExpiresAt?.toISOString() ?? null,
    backfill: {
      days: row.backfillDays,
      from: row.backfillFrom?.toISOString() ?? null,
      completedAt: row.backfillCompletedAt?.toISOString() ?? null,
      state: backfillState(row),
    },
  };
}

function backfillState(row: {
  backfillDays: number | null;
  backfillCompletedAt: Date | null;
}): 'not_started' | 'running' | 'completed' {
  if (row.backfillCompletedAt !== null) return 'completed';
  if (row.backfillDays !== null) return 'running';
  return 'not_started';
}
